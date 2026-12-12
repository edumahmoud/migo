-- v291: messaging channel (SMS provider vs Telegram) + SMS delivery log
--
-- The platform verifies phones over Telegram today. Some users never install
-- Telegram, so the admin can switch the whole messaging channel to an SMS
-- provider. The channel is a platform setting; the provider itself is an
-- adapter behind a small interface (like the payment gateways), so switching
-- providers never touches the call sites.
--
-- Nothing here sends a message. The stub provider only records what it would
-- have sent, until a real provider is approved and configured.

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS messaging_channel TEXT NOT NULL DEFAULT 'telegram';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'institution_settings_messaging_channel_check'
  ) THEN
    ALTER TABLE public.institution_settings
      ADD CONSTRAINT institution_settings_messaging_channel_check
      CHECK (messaging_channel IN ('telegram', 'sms'));
  END IF;
END $$;

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS sms_provider TEXT NOT NULL DEFAULT 'stub';

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS sms_sender_name TEXT;

-- Every SMS attempt is recorded, successful or not, so an admin can see what
-- was sent, when, through which provider, and why a message failed.
CREATE TABLE IF NOT EXISTS public.sms_messages (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             UUID REFERENCES public.users(id) ON DELETE SET NULL,
  phone               TEXT NOT NULL,
  provider            TEXT NOT NULL,
  purpose             TEXT NOT NULL,
  body                TEXT NOT NULL,
  status              TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  provider_message_id TEXT,
  error               TEXT,
  attempts            INTEGER NOT NULL DEFAULT 0,
  sent_at             TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sms_messages_phone ON public.sms_messages(phone);
CREATE INDEX IF NOT EXISTS idx_sms_messages_user ON public.sms_messages(user_id);
CREATE INDEX IF NOT EXISTS idx_sms_messages_created ON public.sms_messages(created_at DESC);

ALTER TABLE public.sms_messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sms_messages_admin_all ON public.sms_messages;
CREATE POLICY sms_messages_admin_all
  ON public.sms_messages FOR ALL
  USING (public.is_admin());
