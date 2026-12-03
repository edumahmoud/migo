-- Rollback for v228_private_file_buckets.sql: restore public buckets and the
-- four wide read policies exactly as they were before the migration.

UPDATE storage.buckets SET public = true
WHERE name IN ('user-files', 'video-files', 'subject-files', 'report-evidence');

CREATE POLICY "Users can view user files" ON storage.objects
  FOR SELECT TO anon, authenticated USING (bucket_id = 'user-files');

CREATE POLICY "Anyone can view subject files" ON storage.objects
  FOR SELECT TO anon, authenticated USING (bucket_id = 'subject-files');

CREATE POLICY "Anyone can read evidence" ON storage.objects
  FOR SELECT TO public USING (bucket_id = 'report-evidence');

CREATE POLICY "Authenticated users can read course files" ON storage.objects
  FOR SELECT TO public USING (bucket_id = 'user-files' AND (storage.foldername(name))[1] = ANY (ARRAY['courses', 'subjects']));
