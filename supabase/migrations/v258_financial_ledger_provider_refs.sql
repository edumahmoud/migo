-- v258 — provider-side references on the ledger and the webhook log, plus a
--        read-only audit view over them.
--
-- Why: the ledger stores the provider transaction id and the money split, but
-- not the provider ORDER reference nor the amount the provider itself reports.
-- Auditing the 300 EGP payment of 2026-12-08 meant reconstructing both from
-- `payments.raw_payload` and from the Paymob dashboard by hand, and the
-- redirect-replay defect guarded by v255 could only be spotted by a manual
-- join across three tables.
--
-- These three nullable columns let the daily audit compare our ledger with what
-- the provider says, per row, without reading a JSON blob.
--
-- Additive only: three nullable columns with no default, no backfill, no row is
-- read, updated or deleted, and no trigger or policy changes. The view is
-- read-only and runs with the caller's rights (security_invoker), so it can
-- never widen what a role may see.
--
-- Rollback: v258_financial_ledger_provider_refs_rollback.sql

ALTER TABLE public.financial_ledger
  ADD COLUMN IF NOT EXISTS provider_order_ref TEXT,
  ADD COLUMN IF NOT EXISTS provider_amount    NUMERIC(12,2);

ALTER TABLE public.payment_webhook_events
  ADD COLUMN IF NOT EXISTS provider_order_ref TEXT;

COMMENT ON COLUMN public.financial_ledger.provider_order_ref IS
  'Provider order reference (e.g. Paymob order id) this payment belongs to. NULL on rows written before v258.';
COMMENT ON COLUMN public.financial_ledger.provider_amount IS
  'Amount the provider reports for the transaction, in the ledger currency. NULL when not recorded.';
COMMENT ON COLUMN public.payment_webhook_events.provider_order_ref IS
  'Provider order reference carried by the webhook payload. NULL on rows written before v258.';

CREATE OR REPLACE VIEW public.v_financial_ledger_audit
WITH (security_invoker = true) AS
SELECT
  l.id                    AS ledger_id,
  l.order_id,
  l.payment_id,
  l.status,
  l.currency,
  l.created_at,
  l.provider_payment_id,
  l.provider_order_ref,
  l.provider_amount,
  l.gross_amount,
  l.gateway_fee,
  l.platform_share,
  l.teacher_share,
  split_part(l.provider_payment_id, ':', 1) AS provider_transaction_id,
  (l.provider_payment_id IS DISTINCT FROM split_part(l.provider_payment_id, ':', 1))
                          AS has_composite_ref,
  (SELECT count(*)
     FROM public.payment_webhook_events w
    WHERE w.provider_transaction_id = split_part(l.provider_payment_id, ':', 1)
      AND w.order_id = l.order_id) AS webhook_matches_order,
  (SELECT count(*)
     FROM public.payment_webhook_events w
    WHERE l.provider_order_ref IS NOT NULL
      AND w.provider_order_ref = l.provider_order_ref) AS webhook_matches_ref,
  (SELECT e.amount_cents
     FROM public.financial_events e
    WHERE e.idempotency_key = 'ledger:' || l.id || ':payment') AS event_payment_cents,
  (SELECT e.amount_cents
     FROM public.financial_events e
    WHERE e.idempotency_key = 'ledger:' || l.id || ':fee') AS event_fee_cents
FROM public.financial_ledger l;

COMMENT ON VIEW public.v_financial_ledger_audit IS
  'Read-only per-ledger-row audit: provider references, webhook match, composite-ref flag and the dual-written event amounts. v258.';
