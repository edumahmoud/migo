-- v221: restrict public-bucket uploads to the uploader's own path, and
-- restore the service_role grant the rate-limits migration forgot.
--
-- 1. report-evidence: any authenticated user could INSERT objects at ANY
--    path in this public bucket. Legit uploads go through the server route
--    /api/reports/upload-evidence (service role, path <userId>/<file>), so
--    the client policy is only a fallback — scope it to the user's own
--    folder.
--
-- 2. lesson-images: same any-path hole. The only direct client upload is
--    rich-text-editor.tsx, which always writes
--    lessons/<subjectId>/<userId>/<file> — scope the policy to that shape.
--    (The teacher-specific policy using foldername(name)[2] predates the
--    current path layout; it stays in place and is additive.)
--
-- 3. 20261121194500_distributed_rate_limits.sql revoked EXECUTE on
--    public.check_rate_limit from public/anon/authenticated but never
--    granted it to service_role, so every server-side RPC call fails and
--    checkRateLimitDistributed silently falls back to the per-instance
--    in-memory limiter. Grant EXECUTE to service_role only.
--
-- Rollback: see v221_storage_and_rate_limit_rollback.sql

DROP POLICY IF EXISTS "Authenticated users can upload evidence" ON storage.objects;
CREATE POLICY "Authenticated users can upload evidence" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'report-evidence'
    AND (storage.foldername(name))[1] = (auth.uid())::text
  );

DROP POLICY IF EXISTS "Authenticated users can upload lesson images" ON storage.objects;
CREATE POLICY "Authenticated users can upload lesson images" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'lesson-images'
    AND (storage.foldername(name))[1] = 'lessons'
    AND (storage.foldername(name))[3] = (auth.uid())::text
  );

GRANT EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) TO service_role;
