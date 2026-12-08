-- Rollback of v248_financial_events.sql
-- The log is additive: dropping it loses the events, never a booking. The source tables
-- (financial_ledger, refunds, teacher_payouts, teacher_debits, platform_expenses) are
-- untouched by v248, so the app keeps working exactly as before.
DROP VIEW IF EXISTS public.financial_ledger_classified;
DROP FUNCTION IF EXISTS public.append_financial_event(JSONB);
DROP TABLE IF EXISTS public.financial_events;   -- drops its triggers and indexes with it
