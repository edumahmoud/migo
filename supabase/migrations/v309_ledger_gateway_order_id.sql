-- v309 - record the provider's own order id next to the payment.
--
-- APPLIED WITH the deploy that shows it in سجل العمليات.
--
-- A Kashier payment carries two identifiers: the transaction id we already store
-- (TX-5565791862) and Kashier's own order id, which is what their dashboard shows
-- and what support asks for. The order uuid we send them is a third, ours.
--
-- Field names, read from the recorded Kashier payload of the two December
-- transactions (gateway_fee_actuals.raw), not from documentation:
--   body.order.orderId        -> Kashier's own order id   (stored here)
--   body.merchantOrderId      -> the order uuid we sent
--   body.order.feeTrxAmount   -> the fee,  body.order.feeVatAmount -> its VAT
--
-- The two existing rows are backfilled from those recorded payloads. Nothing else
-- changes: no amount, no fee, no split.

BEGIN;

ALTER TABLE public.financial_ledger ADD COLUMN IF NOT EXISTS gateway_order_id text;

UPDATE public.financial_ledger l
SET gateway_order_id = v.provider_order_id,
    updated_at = now()
FROM (VALUES
  ('24464f95-1308-4dab-8c55-facd1d124e74'::uuid, '0ce1a19b-96f6-468d-a449-749969686de3'), -- TX-5565791862
  ('84d07e7f-2f8b-490a-b88d-119535e17a67'::uuid, '05a11665-521f-4b50-aa7c-5c0e2add879c')  -- TX-5565791858
) AS v(ledger_id, provider_order_id)
WHERE l.id = v.ledger_id
  AND l.gateway_order_id IS NULL;

COMMENT ON COLUMN public.financial_ledger.gateway_order_id IS
  'The provider''s own order id for this payment (Kashier: body.order.orderId). Different from order_id, which is the merchant reference we sent.';

COMMIT;
