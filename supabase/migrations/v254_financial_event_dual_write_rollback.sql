-- =============================================================
-- v254_financial_event_dual_write_rollback.sql
--
-- Turns dual write off and removes everything v254 added: the two triggers, their
-- functions, the builder, the failure recorder and the two tables.
--
-- It never deletes a financial event. Events written while dual write was on stay
-- in the log; they are the same rows the backfill would have written, keyed the
-- same way, so the log stays consistent after the rollback and a later backfill
-- adds nothing.
--
-- The app does not call any of this: rolling back changes no TypeScript path.
-- =============================================================

DROP TRIGGER IF EXISTS financial_ledger_dual_write ON public.financial_ledger;
DROP TRIGGER IF EXISTS refunds_dual_write ON public.refunds;

DROP FUNCTION IF EXISTS public.financial_ledger_dual_write();
DROP FUNCTION IF EXISTS public.refunds_dual_write();
DROP FUNCTION IF EXISTS public.record_financial_events_for_ledger(UUID, TEXT);
DROP FUNCTION IF EXISTS public.log_financial_event_failure(TEXT, UUID, UUID, TEXT, TEXT, JSONB);

DROP TABLE IF EXISTS public.financial_event_write_failures;
DROP TABLE IF EXISTS public.financial_events_config;

COMMENT ON TABLE public.financial_events IS
  'Append-only financial events (v248). Written by backfill_financial_events() and, while v254 dual write was on, by the financial_ledger/refunds triggers.';
