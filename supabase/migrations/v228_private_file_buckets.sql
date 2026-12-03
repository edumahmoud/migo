-- v228: Move user content behind signed URLs (serve route /api/files/serve).
--
-- 1) The buckets below stop being publicly readable. Stored "public" URLs in
--    the DB stay as identifiers; the serve route authorizes and redirects to
--    short-lived signed URLs.
-- 2) Drop the SELECT policies that granted wide read access (anyone / any
--    authenticated user). The remaining per-owner / per-enrollment / share
--    policies stay as defense-in-depth for direct storage-API access.
--
-- Rollback: v228_private_file_buckets_rollback.sql

UPDATE storage.buckets SET public = false
WHERE name IN ('user-files', 'video-files', 'subject-files', 'report-evidence');

DROP POLICY IF EXISTS "Users can view user files" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can view subject files" ON storage.objects;
DROP POLICY IF EXISTS "Anyone can read evidence" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can read course files" ON storage.objects;
