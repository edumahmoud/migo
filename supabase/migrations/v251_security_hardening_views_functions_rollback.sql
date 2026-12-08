-- Rollback for v251_security_hardening_views_functions.sql
-- Restores the pre-2026-12-08 state. Run top to bottom in one go.
-- Each block is independent, so you can also roll back only the part that broke.

-- ---------------------------------------------------------------------------
-- 1. Views back to owner privileges (the original, pre-hardening behaviour).
-- ---------------------------------------------------------------------------
alter view public.chat_messages set (security_invoker = false);
alter view public.students_with_teams set (security_invoker = false);
alter view public.teacher_student_performance set (security_invoker = false);

-- ---------------------------------------------------------------------------
-- 2. Internal helpers: drop the pinned search_path and hand EXECUTE back to
--    PUBLIC, anon and authenticated, which is how they were granted before.
-- ---------------------------------------------------------------------------
alter function public.generate_report_number() reset search_path;
alter function public.is_enrolled(uuid, uuid) reset search_path;
alter function public.report_handler_for_teacher(uuid) reset search_path;
alter function public.generate_sequential_code(text, text, text, text) reset search_path;

grant execute on function public.generate_report_number() to public;
grant execute on function public.is_enrolled(uuid, uuid) to public;
grant execute on function public.report_handler_for_teacher(uuid) to public;
grant execute on function public.generate_sequential_code(text, text, text, text) to public;
grant execute on function public.generate_report_number() to anon, authenticated;
grant execute on function public.is_enrolled(uuid, uuid) to anon, authenticated;
grant execute on function public.report_handler_for_teacher(uuid) to anon, authenticated;
grant execute on function public.generate_sequential_code(text, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. record_video_view back to a single definer function with no ownership
--    check, which is how it behaved before. record_video_view_core keeps the
--    original body, so the wrapper simply forwards to it.
-- ---------------------------------------------------------------------------
grant execute on function public.record_video_view_core(uuid, uuid) to authenticated;

create or replace function public.record_video_view(p_video_id uuid, p_user_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  return public.record_video_view_core(p_video_id, p_user_id);
end;
$$;

grant execute on function public.record_video_view(uuid, uuid) to public, anon, authenticated;
