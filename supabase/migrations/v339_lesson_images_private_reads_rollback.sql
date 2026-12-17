-- Rollback for v339: restore public read on the lesson-images bucket.
-- Only needed if something outside /api/files/serve turns out to read these
-- objects directly (no stored public URL exists in lessons or summaries).

begin;

create policy "Anyone can read lesson images"
  on storage.objects for select
  using (bucket_id = 'lesson-images'::text);

create policy "Anyone can view lesson images"
  on storage.objects for select
  using (bucket_id = 'lesson-images'::text);

commit;
