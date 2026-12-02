-- v215: refund webhook reconciliation + verification columns.
ALTER TABLE public.refunds ADD COLUMN IF NOT EXISTS webhook_confirmed_at timestamptz;
ALTER TABLE public.refunds ADD COLUMN IF NOT EXISTS verified_at timestamptz;
ALTER TABLE public.refunds ADD COLUMN IF NOT EXISTS verified_paymob_refunded_cents bigint;
-- A Paymob refund transaction can be booked only once (late/duplicate callbacks).
CREATE UNIQUE INDEX IF NOT EXISTS refunds_provider_refund_id_uniq
  ON public.refunds(provider_refund_id) WHERE provider_refund_id IS NOT NULL;
