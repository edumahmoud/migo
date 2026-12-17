-- ============================================================
-- v339: lesson images are read only through /api/files/serve
-- ============================================================
-- The bucket has been private (storage.buckets.public = false) for a while, but
-- two storage.objects SELECT policies still granted every role read on it:
--   "Anyone can read lesson images"   (SELECT, roles {public})
--   "Anyone can view lesson images"   (SELECT, roles {public})
-- With the bucket private they were a latent hole: the moment anon could pass
-- the other policy on storage.objects, they would have opened the whole bucket.
--
-- Reads now go through /api/files/serve only: it authenticates the caller and
-- canAccessFile() allows any signed-in user for this bucket (see
-- src/lib/file-access.ts), which is exactly what the old public policies did.
-- Uploads are untouched: the two INSERT policies, the teacher UPDATE/DELETE
-- policies and the admin ALL policy all stay.
--
-- Applied live on 2026-12-17 after the upload endpoints were proven to return
-- the serving route (src/app/api/lessons/upload-image/__tests__/serve-url.test.ts).
-- ============================================================

begin;

drop policy if exists "Anyone can read lesson images" on storage.objects;
drop policy if exists "Anyone can view lesson images" on storage.objects;

commit;
