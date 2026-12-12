DROP INDEX IF EXISTS public.idx_otp_codes_provider;
ALTER TABLE public.otp_codes DROP COLUMN IF EXISTS provider_message_id;
ALTER TABLE public.otp_codes DROP COLUMN IF EXISTS provider;
