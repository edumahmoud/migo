-- Rollback for v266. The attempts table is dropped last: it holds the only
-- record of superseded attempts, so read it before rolling back.
DELETE FROM public.fee_catalog WHERE code = 'kashier';
DROP TABLE IF EXISTS public.order_payment_attempts;
ALTER TABLE public.orders DROP COLUMN IF EXISTS provider_session_id;
