-- v258 rollback — removes the audit view and the three nullable columns added
-- by v258_financial_ledger_provider_refs.sql.
--
-- Safe to run at any time: the columns carry no constraints, no defaults and no
-- indexes, and nothing else in the schema depends on them. Rows that were
-- written while the columns existed lose those three values, which is the
-- intended effect of the rollback.

DROP VIEW IF EXISTS public.v_financial_ledger_audit;

ALTER TABLE public.payment_webhook_events
  DROP COLUMN IF EXISTS provider_order_ref;

ALTER TABLE public.financial_ledger
  DROP COLUMN IF EXISTS provider_amount,
  DROP COLUMN IF EXISTS provider_order_ref;
