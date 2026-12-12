ALTER TABLE public.institution_settings DROP CONSTRAINT IF EXISTS institution_settings_messaging_channel_check;
UPDATE public.institution_settings SET messaging_channel = 'telegram' WHERE messaging_channel NOT IN ('telegram', 'sms');
ALTER TABLE public.institution_settings
  ADD CONSTRAINT institution_settings_messaging_channel_check
  CHECK (messaging_channel IN ('telegram', 'sms'));
