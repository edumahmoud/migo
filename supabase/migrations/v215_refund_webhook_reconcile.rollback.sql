DROP INDEX IF EXISTS public.refunds_provider_refund_id_uniq;
ALTER TABLE public.refunds DROP COLUMN IF EXISTS verified_paymob_refunded_cents;
ALTER TABLE public.refunds DROP COLUMN IF EXISTS verified_at;
ALTER TABLE public.refunds DROP COLUMN IF EXISTS webhook_confirmed_at;
