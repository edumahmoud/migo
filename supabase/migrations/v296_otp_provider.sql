-- v296: record which channel produced an OTP row.
--
-- An Authevo code is generated and checked by Authevo, so the row carries no local
-- hash — only the provider and the provider's message id. The columns are nullable:
-- every existing row is a Telegram row and needs no backfill.
--
-- Rollback: v296_otp_provider_rollback.sql
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS provider TEXT;
ALTER TABLE public.otp_codes ADD COLUMN IF NOT EXISTS provider_message_id TEXT;
CREATE INDEX IF NOT EXISTS idx_otp_codes_provider ON public.otp_codes (provider, created_at DESC);
