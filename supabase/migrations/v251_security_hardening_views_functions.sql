-- 2026-12-08 security hardening: view privilege escalation + SECURITY DEFINER hygiene
-- Applied to production (Supabase project tuoxwggvafuuabugdduh) on 2026-12-08 and verified via psql.
-- Every statement is idempotent and safe to re-run.
-- Rollback: v251_security_hardening_views_functions_rollback.sql

-- ---------------------------------------------------------------------------
-- 1. Views were running with the view owner's privileges, which bypassed RLS on
--    the base tables for any authenticated caller. security_invoker makes them
--    run with the querying user's rights, so the underlying policies apply.
-- ---------------------------------------------------------------------------
alter view public.chat_messages set (security_invoker = true);
alter view public.students_with_teams set (security_invoker = true);
alter view public.teacher_student_performance set (security_invoker = true);

-- ---------------------------------------------------------------------------
-- 2. Internal helpers: pin search_path, and stop anon/authenticated from calling
--    them directly. Nothing in the app, a view, a policy or a cron job calls them;
--    triggers and definer functions reach them as their owner.
--    Note: revoking from anon/authenticated alone is not enough, because
--    Postgres grants EXECUTE to PUBLIC by default.
-- ---------------------------------------------------------------------------
alter function public.generate_report_number() set search_path = public;
alter function public.is_enrolled(uuid, uuid) set search_path = public;
alter function public.report_handler_for_teacher(uuid) set search_path = public;
alter function public.generate_sequential_code(text, text, text, text) set search_path = public;

revoke execute on function public.generate_report_number() from public, anon, authenticated;
revoke execute on function public.is_enrolled(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.report_handler_for_teacher(uuid) from public, anon, authenticated;
revoke execute on function public.generate_sequential_code(text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. record_video_view took the user id as a parameter, so any signed-in caller
--    could write view rows for somebody else. The original body moves to
--    record_video_view_core (owner-only), and record_video_view becomes a
--    definer wrapper that refuses to act for a user other than auth.uid().
--    The two client callers keep working unchanged.
-- ---------------------------------------------------------------------------
-- On a database that has not been through this yet, the original body still
-- lives in record_video_view, so move it to the core name first. On production
-- the core already exists and this block is a no-op.
do $$
begin
  if to_regprocedure('public.record_video_view_core(uuid,uuid)') is null then
    alter function public.record_video_view(uuid, uuid) rename to record_video_view_core;
  end if;
end $$;

alter function public.record_video_view_core(uuid, uuid) set search_path = public;
revoke execute on function public.record_video_view_core(uuid, uuid) from public, anon, authenticated;

-- The guard is written exactly as it is deployed on production: a single CASE,
-- so a caller with no authenticated user (auth.uid() is null) also gets false
-- instead of a write for the id it passed. Keep the body text identical to what
-- production holds, so re-running this file cannot weaken the guard.
create or replace function public.record_video_view(p_video_id uuid, p_user_id uuid)
returns boolean
language sql
security definer
set search_path = public
as $function$select case when p_user_id=auth.uid() then public.record_video_view_core(p_video_id,p_user_id) else false end$function$;

revoke execute on function public.record_video_view(uuid, uuid) from public, anon;
grant execute on function public.record_video_view(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- Ops actions applied in the same pass, kept here for the record. They are not
-- schema changes, so they are not replayed by this file:
--   * dropped 33 scratch tables named _bk_wipe_20261206_* and _bk_del_20261206_*
--     (verified: no code, view, function or cron job referenced them).
--     Kept: _bk_fn, _bk_policies, _bk_report_assign, _bk_report_assign2, which are
--     rollback fixtures for v155, v156, v174 and v175.
--   * storage bucket "avatars" set to private (0 objects, no code path used it;
--     avatar uploads go to the private user-files bucket through /api/avatar).
--     Reverse with: update storage.buckets set public = true where id = 'avatars';
-- ---------------------------------------------------------------------------
