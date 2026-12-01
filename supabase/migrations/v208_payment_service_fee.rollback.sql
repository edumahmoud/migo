DELETE FROM public.fee_catalog WHERE code = 'payment_service'
  AND NOT EXISTS (SELECT 1 FROM public.order_fees o WHERE o.fee_catalog_id = fee_catalog.id);
ALTER TABLE public.order_fees DROP COLUMN IF EXISTS fixed_value;
ALTER TABLE public.fee_catalog DROP COLUMN IF EXISTS fixed_value;
