-- Rollback of v345: the chat attachment columns, the bucket and its policies.
DROP POLICY IF EXISTS "chat media delete own" ON storage.objects;
DROP POLICY IF EXISTS "chat media read by participants" ON storage.objects;
DROP POLICY IF EXISTS "chat media upload own folder" ON storage.objects;

-- Empty the bucket before removing it, so the delete is allowed.
DELETE FROM storage.objects WHERE bucket_id = 'chat-media';
DELETE FROM storage.buckets WHERE id = 'chat-media';

ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_attachment_duration_check,
  DROP CONSTRAINT IF EXISTS messages_attachment_size_check,
  DROP CONSTRAINT IF EXISTS messages_attachment_type_check,
  DROP COLUMN IF EXISTS attachment_duration_seconds,
  DROP COLUMN IF EXISTS attachment_size,
  DROP COLUMN IF EXISTS attachment_name,
  DROP COLUMN IF EXISTS attachment_mime,
  DROP COLUMN IF EXISTS attachment_type,
  DROP COLUMN IF EXISTS attachment_path;
