-- Rollback for v338: restore the live definitions captured 2026-12-17 and drop the function.
begin;

drop policy if exists "Students can view lectures in entitled subjects" on public.lectures;
create policy "Students can view lectures in enrolled subjects"
  on public.lectures for select
  using (subject_id in (select public.get_student_subject_ids(auth.uid())));

drop policy if exists "Students can view scorm packages in entitled subjects" on public.scorm_packages;
create policy "Students can view scorm packages"
  on public.scorm_packages for select
  using (subject_id in (select public.get_student_subject_ids(auth.uid())));

drop policy if exists "Students can view scorm resources in entitled subjects" on public.scorm_resources;
create policy "Students can view scorm resources"
  on public.scorm_resources for select
  using (
    exists (
      select 1 from public.scorm_packages p
       where p.id = scorm_resources.package_id
         and p.subject_id in (select public.get_student_subject_ids(auth.uid()))
    )
  );

drop policy if exists "Authenticated users can read subject videos" on storage.objects;
create policy "Authenticated users can read subject videos"
  on storage.objects for select
  using (
    (bucket_id = 'video-files'::text)
    and (
      exists (
        select 1 from public.subject_videos sv join public.subjects s on sv.subject_id = s.id
         where s.teacher_id = auth.uid() and sv.video_url like ('%'::text || s.name || '%'::text)
      )
      or exists (
        select 1 from public.subject_videos sv join public.subject_students ss on sv.subject_id = ss.subject_id
         where ss.student_id = auth.uid() and sv.video_url like ('%'::text || objects.name || '%'::text)
      )
    )
  );

drop policy if exists "Students can read subject files" on storage.objects;
create policy "Students can read subject files"
  on storage.objects for select
  using (
    (bucket_id = 'user-files'::text)
    and exists (
      select 1 from public.subject_files sf join public.subject_students ss on sf.subject_id = ss.subject_id
       where ss.student_id = auth.uid() and ss.status = 'approved'::text
         and sf.file_url like ('%'::text || objects.name || '%'::text)
    )
  );

drop policy if exists "Students can view videos in entitled subjects" on public.subject_videos;
create policy "Students can view videos in enrolled subjects"
  on public.subject_videos for select
  using (subject_id in (select public.get_student_subject_ids(auth.uid())));

drop policy if exists "Students can view files in entitled subjects" on public.subject_files;
create policy "Students can view files in enrolled subjects"
  on public.subject_files for select
  using (subject_id in (select public.get_student_subject_ids(auth.uid())));

drop function if exists public.get_student_subject_ids_entitled(uuid);
commit;
