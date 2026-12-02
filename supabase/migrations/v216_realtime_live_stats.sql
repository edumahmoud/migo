-- v216 — Live stat cards: publish change events for the tables behind the
-- dashboard statistic cards, and add the missing admin SELECT policies that
-- Supabase Realtime needs (realtime delivers postgres_changes only for rows
-- the subscriber's JWT can SELECT under RLS).
--
-- Single DO block on purpose: the Supabase SQL editor "Run" executes only the
-- first statement of a multi-statement script.
--
-- Rollback: supabase/migrations/v216_realtime_live_stats_rollback.sql

DO $$
DECLARE
  t text;
BEGIN
  -- Admins already read these tables through the service-role API; these only
  -- let realtime deliver change events to an admin's own session.
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'financial_ledger' AND policyname = 'fl_admin_read') THEN
    EXECUTE 'CREATE POLICY fl_admin_read ON public.financial_ledger FOR SELECT USING (public.is_admin())';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_expenses' AND policyname = 'pe_admin_read') THEN
    EXECUTE 'CREATE POLICY pe_admin_read ON public.platform_expenses FOR SELECT USING (public.is_admin())';
  END IF;

  -- Publish changes for the stat-card source tables (idempotent).
  FOREACH t IN ARRAY ARRAY[
    'financial_ledger',
    'orders',
    'payments',
    'subject_students',
    'platform_expenses',
    'users',
    'subjects'
  ]
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;
