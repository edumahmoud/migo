-- =====================================================
-- v345: a chat message can carry one image or one short video
--
-- WHAT
-- 1. messages gains the attachment columns (path, kind, mime, name, size, length).
--    The kind is image or video, a video is at most 60 seconds, and the size ceilings
--    match src/lib/chat/media-limits.ts.
-- 2. A private storage bucket `chat-media`. Objects are stored at
--    <conversationId>/<userId>/<uuid>.<ext>.
-- 3. Policies: a signed-in person may upload into their own folder; only a participant
--    of that conversation may read the object; the uploader may delete their own file.
--
-- The length is checked by /api/chat/upload from the file itself, not from the client.
-- =====================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS attachment_path TEXT,
  ADD COLUMN IF NOT EXISTS attachment_type TEXT,
  ADD COLUMN IF NOT EXISTS attachment_mime TEXT,
  ADD COLUMN IF NOT EXISTS attachment_name TEXT,
  ADD COLUMN IF NOT EXISTS attachment_size BIGINT,
  ADD COLUMN IF NOT EXISTS attachment_duration_seconds NUMERIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_attachment_type_check') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_attachment_type_check
      CHECK (attachment_type IS NULL OR attachment_type IN ('image', 'video'));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_attachment_size_check') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_attachment_size_check
      CHECK (
        attachment_size IS NULL
        OR (attachment_type = 'image' AND attachment_size <= 5 * 1024 * 1024)
        OR (attachment_type = 'video' AND attachment_size <= 50 * 1024 * 1024)
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'messages_attachment_duration_check') THEN
    ALTER TABLE public.messages
      ADD CONSTRAINT messages_attachment_duration_check
      CHECK (
        attachment_type IS DISTINCT FROM 'video'
        OR (attachment_duration_seconds IS NOT NULL AND attachment_duration_seconds <= 60)
      );
  END IF;
END $$;

INSERT INTO storage.buckets (id, name, public)
VALUES ('chat-media', 'chat-media', false)
ON CONFLICT (id) DO NOTHING;

-- Upload: only into your own folder, only while you belong to the conversation.
DROP POLICY IF EXISTS "chat media upload own folder" ON storage.objects;
CREATE POLICY "chat media upload own folder" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'chat-media'
    AND (storage.foldername(name))[2] = auth.uid()::text
    AND EXISTS (
      SELECT 1 FROM public.conversation_participants cp
      WHERE cp.conversation_id::text = (storage.foldername(name))[1]
        AND cp.user_id = auth.uid()
    )
  );

-- Read: only a participant of the conversation the object belongs to.
DROP POLICY IF EXISTS "chat media read by participants" ON storage.objects;
CREATE POLICY "chat media read by participants" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'chat-media'
    AND EXISTS (
      SELECT 1 FROM public.conversation_participants cp
      WHERE cp.conversation_id::text = (storage.foldername(name))[1]
        AND cp.user_id = auth.uid()
    )
  );

-- Delete: the person who uploaded it.
DROP POLICY IF EXISTS "chat media delete own" ON storage.objects;
CREATE POLICY "chat media delete own" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'chat-media'
    AND (storage.foldername(name))[2] = auth.uid()::text
  );
