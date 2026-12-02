-- Rollback for v216_realtime_live_stats.sql
DROP POLICY IF EXISTS fl_admin_read ON public.financial_ledger;
DROP POLICY IF EXISTS pe_admin_read ON public.platform_expenses;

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
    IF EXISTS (
      SELECT 1 FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime DROP TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;
