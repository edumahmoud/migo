-- v210: a fee belongs to a payment gateway. NULL = applies to every gateway.
ALTER TABLE public.fee_catalog ADD COLUMN IF NOT EXISTS gateway_provider text;
ALTER TABLE public.order_fees ADD COLUMN IF NOT EXISTS gateway_provider text;
-- The existing Paymob fee belongs to Paymob.
UPDATE public.fee_catalog SET gateway_provider = 'paymob' WHERE code = 'paymob' AND gateway_provider IS NULL;
