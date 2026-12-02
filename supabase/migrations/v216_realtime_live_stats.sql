-- v216 — Live stat cards: publish change events for the tables behind the
-- dashboard statistic cards, and add the missing admin SELECT policies that
-- Supabase Realtime needs (realtime delivers postgres_changes only for rows
-- the subscriber's JWT can SELECT under RLS).
--
-- Rollback: supabase/migrations/v216_realtime_live_stats_rollback.sql

-- 1) Admins already read these tables through the service-role API; this only
--    lets realtime deliver change events to an admin's own session.
DROP POLICY IF EXISTS fl_admin_read ON public.financial_ledger;
CREATE POLICY fl_admin_read
  ON public.financial_ledger FOR SELECT
  USING (public.is_admin());

DROP POLICY IF EXISTS pe_admin_read ON public.platform_expenses;
CREATE POLICY pe_admin_read
  ON public.platform_expenses FOR SELECT
  USING (public.is_admin());

-- 2) Publish changes for the stat-card source tables (idempotent).
DO $$
DECLARE
  t text;
BEGIN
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
