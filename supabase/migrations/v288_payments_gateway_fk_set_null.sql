-- v288 — deleting a gateway must never delete the payments taken through it.
--
-- payments.gateway_id was created ON DELETE CASCADE (v77), so clearing the
-- gateway configuration in إدارة البيانات silently removed every payment row
-- that referenced it. Payments are financial history: the gateway reference is
-- a pointer, not an owner. SET NULL keeps the payment and drops the pointer.
ALTER TABLE public.payments ALTER COLUMN gateway_id DROP NOT NULL;

ALTER TABLE public.payments DROP CONSTRAINT IF EXISTS payments_gateway_id_fkey;

ALTER TABLE public.payments
  ADD CONSTRAINT payments_gateway_id_fkey
  FOREIGN KEY (gateway_id) REFERENCES public.payment_gateways(id) ON DELETE SET NULL;

COMMENT ON CONSTRAINT payments_gateway_id_fkey ON public.payments IS
  'v288: ON DELETE SET NULL — clearing gateway configuration keeps the payment history.';
