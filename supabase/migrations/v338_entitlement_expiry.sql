-- ============================================================
-- v338: entitlement expiry — access ends when the period ends
-- ============================================================
-- get_student_subject_ids() is the backbone of RLS across the course surface and
-- only checks that an enrollment row exists. An ended period keeps reading every
-- lecture, SCORM package and video in that course.
--
-- Two functions, deliberately:
--   get_student_subject_ids()           — any approved enrollment (display, history)
--   get_student_subject_ids_entitled()  — approved AND unexpired (content access)
--
-- Every policy below is rewritten from the LIVE definition captured on
-- 2026-12-17, not from an earlier migration file. Two corrections against the
-- first draft of this migration:
--   * the subject-files storage policy lives on bucket `user-files`, not a bucket
--     named `subject-files`;
--   * the video policy's student branch joins subject_videos to subject_students
--     directly (it never called get_student_subject_ids), so the expiry check is
--     added to that join instead of restructuring the policy.
-- Display surfaces (assignments, attendance, polls, poll options/responses,
-- scorm tracking inserts) stay on the old function on purpose: an expired student
-- keeps their history and loses the material.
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
     -- self-lookup only, or service_role (auth.uid() is null), like the original
     and ($1 = auth.uid() or auth.uid() is null);
$$;

revoke all on function public.get_student_subject_ids_entitled(uuid) from public;
grant execute on function public.get_student_subject_ids_entitled(uuid) to authenticated, anon;

-- ── lectures ────────────────────────────────────────────────────
drop policy if exists "Students can view lectures in enrolled subjects" on public.lectures;
create policy "Students can view lectures in entitled subjects"
  on public.lectures for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

-- ── scorm packages ──────────────────────────────────────────────
drop policy if exists "Students can view scorm packages" on public.scorm_packages;
create policy "Students can view scorm packages in entitled subjects"
  on public.scorm_packages for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

-- ── scorm resources ─────────────────────────────────────────────
drop policy if exists "Students can view scorm resources" on public.scorm_resources;
create policy "Students can view scorm resources in entitled subjects"
  on public.scorm_resources for select
  using (
    exists (
      select 1 from public.scorm_packages p
       where p.id = scorm_resources.package_id
         and p.subject_id in (select public.get_student_subject_ids_entitled(auth.uid()))
    )
  );

-- ── storage: video-files ────────────────────────────────────────
-- Teacher branch preserved exactly as it was; only the student branch gains the
-- status and period condition.
drop policy if exists "Authenticated users can read subject videos" on storage.objects;
create policy "Authenticated users can read subject videos"
  on storage.objects for select
  using (
    (bucket_id = 'video-files'::text)
    and (
      (
        exists (
          select 1
            from public.subject_videos sv
            join public.subjects s on sv.subject_id = s.id
           where s.teacher_id = auth.uid()
             and sv.video_url like ('%'::text || s.name || '%'::text)
        )
      )
      or (
        exists (
          select 1
            from public.subject_videos sv
            join public.subject_students ss on sv.subject_id = ss.subject_id
           where ss.student_id = auth.uid()
             and ss.status = 'approved'
             and (ss.current_period_end is null or ss.current_period_end > now())
             and sv.video_url like ('%'::text || objects.name || '%'::text)
        )
      )
    )
  );

-- ── storage: user-files (the subject-files policy) ──────────────
drop policy if exists "Students can read subject files" on storage.objects;
create policy "Students can read subject files"
  on storage.objects for select
  using (
    (bucket_id = 'user-files'::text)
    and exists (
      select 1
        from public.subject_files sf
        join public.subject_students ss on sf.subject_id = ss.subject_id
       where ss.student_id = auth.uid()
         and ss.status = 'approved'
         and (ss.current_period_end is null or ss.current_period_end > now())
         and sf.file_url like ('%'::text || objects.name || '%'::text)
    )
  );

-- ── tables: subject_videos / subject_files ──────────────────────
-- Found live after the first apply: the video and file *table* reads still used
-- the display function, so an expired student could still list the row (and its
-- URL) even though the storage object was gone. Repointed to the entitled set.
drop policy if exists "Students can view videos in enrolled subjects" on public.subject_videos;
create policy "Students can view videos in entitled subjects"
  on public.subject_videos for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

drop policy if exists "Students can view files in enrolled subjects" on public.subject_files;
create policy "Students can view files in entitled subjects"
  on public.subject_files for select
  using (subject_id in (select public.get_student_subject_ids_entitled(auth.uid())));

commit;
