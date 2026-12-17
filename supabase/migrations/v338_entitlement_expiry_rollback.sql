-- Rollback for v338: put the pre-v338 policies back and drop the new function.
begin;

drop policy if exists "Students can view files in entitled subjects" on public.subject_files;
create policy "Students can view files in enrolled subjects"
  on public.subject_files for select
  using (subject_id in (select public.get_student_subject_ids(auth.uid())));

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
  using (subject_id in (select public.get_student_subject_ids(auth.uid())));

drop policy if exists "Students can read videos in entitled subjects" on storage.objects;
drop policy if exists "Students can read files in entitled subjects" on storage.objects;

drop function if exists public.get_student_subject_ids_entitled(uuid);

commit;
