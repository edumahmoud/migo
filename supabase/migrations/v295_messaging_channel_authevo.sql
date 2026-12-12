-- v295: the messaging channel can name Authevo (WhatsApp).
--
-- The column already carries the platform's choice of channel; adding a second
-- column for the same decision would let the two disagree. The default stays
-- 'telegram' until the Authevo account is live and the switch is turned on
-- deliberately.
--
-- Rollback: v295_messaging_channel_authevo_rollback.sql
ALTER TABLE public.institution_settings DROP CONSTRAINT IF EXISTS institution_settings_messaging_channel_check;
UPDATE public.institution_settings SET messaging_channel = 'telegram' WHERE messaging_channel NOT IN ('telegram', 'sms', 'authevo');
ALTER TABLE public.institution_settings
  ADD CONSTRAINT institution_settings_messaging_channel_check
  CHECK (messaging_channel IN ('telegram', 'sms', 'authevo'));
