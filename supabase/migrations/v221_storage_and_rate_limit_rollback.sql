-- Rollback for v221_storage_and_rate_limit.sql — restores the original state.

DROP POLICY IF EXISTS "Authenticated users can upload evidence" ON storage.objects;
CREATE POLICY "Authenticated users can upload evidence" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'report-evidence' AND auth.role() = 'authenticated');

DROP POLICY IF EXISTS "Authenticated users can upload lesson images" ON storage.objects;
CREATE POLICY "Authenticated users can upload lesson images" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'lesson-images' AND auth.role() = 'authenticated');

REVOKE EXECUTE ON FUNCTION public.check_rate_limit(text, integer, integer) FROM service_role;
