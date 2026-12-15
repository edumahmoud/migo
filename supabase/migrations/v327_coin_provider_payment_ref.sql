-- v327: the coin rail records which provider payment it has to read back.
--
-- A coin order is confirmed by asking the provider (never by the shared course webhook), so the
-- order keeps the provider's own payment id — Kashier's session id, Paymob's order id — next to the
-- order reference. The gateway is already pinned on the row (provider, gateway_id); this column is
-- the missing half of that pin, so a retry after a default-gateway switch still asks the gateway that
-- actually took the payment.
--
-- Additive and nullable: every existing coin order keeps working, and a sandbox/manual order simply
-- leaves it null.

ALTER TABLE public.coin_orders
  ADD COLUMN IF NOT EXISTS provider_payment_ref text;

COMMENT ON COLUMN public.coin_orders.provider_payment_ref IS
  'The provider''s payment id for this top-up (Kashier session id, Paymob order id), used by the reconcile cron to read the payment back. NULL for sandbox/manual orders.';
