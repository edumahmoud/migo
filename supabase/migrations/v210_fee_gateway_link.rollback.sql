ALTER TABLE public.order_fees DROP COLUMN IF EXISTS gateway_provider;
ALTER TABLE public.fee_catalog DROP COLUMN IF EXISTS gateway_provider;
