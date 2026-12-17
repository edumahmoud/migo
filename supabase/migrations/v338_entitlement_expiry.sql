-- ============================================================
-- v338: entitlement expiry — access ends when the period ends
-- ============================================================
-- get_student_subject_ids() is the backbone of RLS on the whole course surface,
-- and it only checks that an enrollment row exists. An expired period, or a row
-- that is not approved, still returned the subject, so an ended subscription kept
-- reading every video, file, lecture and SCORM resource in it.
--
-- Two functions now, deliberately:
--   get_student_subject_ids()           — any approved enrollment (display, history)
--   get_student_subject_ids_entitled()  — approved AND unexpired (content access)
--
-- Only content policies are repointed. A student whose period ended keeps seeing
-- their own history and past assignments; they lose the material itself.
-- ============================================================

begin;

create or replace function public.get_student_subject_ids_entitled(student_id uuid)
returns setof uuid
language sql
stable
security definer
set search_path = public
as $$
  select ss.subject_id
    from public.subject_students ss
   where ss.student_id = $1
     and ss.status = 'approved'
     and (ss.current_period_end is null or ss.current_period_end > now())
     -- self-lookup only (or service_role, where auth.uid() is null), so the
     -- function can never be used to enumerate another student's courses
     and ($1 = auth.uid() or auth.uid() is null);
$$;

revoke all on function public.get_student_subject_ids_entitled(uuid) from public;
grant execute on function public.get_student_subject_ids_entitled(uuid) to authenticated, anon;

-- ── content tables ──────────────────────────────────────────────
-- subject_files: read
drop policy if exists "Students can view files in enrolled subjects" on public.subject_files;
create policy "Students can view files in entitled subjects"
  on public.subject_files for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

-- lectures: read
drop policy if exists "Students can view lectures in enrolled subjects" on public.lectures;
create policy "Students can view lectures in entitled subjects"
  on public.lectures for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

-- scorm packages and resources: read
drop policy if exists "Students can view scorm packages" on public.scorm_packages;
create policy "Students can view scorm packages in entitled subjects"
  on public.scorm_packages for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

drop policy if exists "Students can view scorm resources" on public.scorm_resources;
create policy "Students can view scorm resources in entitled subjects"
  on public.scorm_resources for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

-- ── storage: the video and file buckets ─────────────────────────
drop policy if exists "Authenticated users can read subject videos" on storage.objects;
create policy "Students can read videos in entitled subjects"
  on storage.objects for select
  using (
    bucket_id = 'video-files'
    and (
      -- teachers keep their own videos
      exists (
        select 1 from public.subject_videos sv
          join public.subjects s on s.id = sv.subject_id
         where s.teacher_id = auth.uid()
           and sv.video_url like '%' || s.name || '%'
      )
      -- students only while entitled
      or exists (
        select 1 from public.subject_videos sv
         where sv.video_url like '%' || name || '%'
           and sv.subject_id in (select public.get_student_subject_ids_entitled(auth.uid()))
      )
      or public.is_admin()
    )
  );

drop policy if exists "Students can read subject files" on storage.objects;
create policy "Students can read files in entitled subjects"
  on storage.objects for select
  using (
    bucket_id = 'subject-files'
    and (
      exists (
        select 1 from public.subject_files sf
          join public.subjects s on s.id = sf.subject_id
         where s.teacher_id = auth.uid()
           and sf.file_url like '%' || s.name || '%'
      )
      or exists (
        select 1 from public.subject_files sf
         where sf.file_url like '%' || name || '%'
           and sf.subject_id in (select public.get_student_subject_ids_entitled(auth.uid()))
      )
      or public.is_admin()
    )
  );

commit;
