-- Rollback of v249_financial_events_shadow.sql
DROP FUNCTION IF EXISTS public.financial_events_shadow_read(DATE, DATE);
DROP FUNCTION IF EXISTS public.backfill_financial_events(DATE, DATE);
DROP FUNCTION IF EXISTS public.platform_expense_occurrences(DATE, DATE);
