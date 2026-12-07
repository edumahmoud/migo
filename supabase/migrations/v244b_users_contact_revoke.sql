-- v244b: قفل أعمدة التواصل في public.users على مستوى الصلاحيات
-- المتطلب: v244 (users_safe + user_email/user_phone) مطبّق، والكود بيقرأ من users_safe (5e59aad4).
--
-- ROLLBACK (تشغيل يدوي كـ postgres):
--   grant select on public.users to authenticated, anon;
--   create or replace view public.students_with_teams as
--     select ss.id as enrollment_id, ss.subject_id, ss.student_id, u.name, u.email, u.avatar_url, u.role, u.gender, u.title_id,
--            st.name as team_name, st.color as team_color, tm.joined_at, ss.status, ss.created_at as enrolled_at
--     from subject_students ss join users u on ss.student_id = u.id
--     left join team_members tm on ss.student_id = tm.student_id
--     left join subject_teams st on tm.team_id = st.id;
--   create or replace view public.teacher_student_performance as
--     select u.id as student_id, u.name as student_name, u.email as student_email,
--            s.id as score_id, s.quiz_id, s.quiz_title, s.score, s.total, s.completed_at,
--            round(s.score::numeric / nullif(s.total, 0)::numeric * 100::numeric) as percentage
--     from users u join teacher_student_links tsl on u.id = tsl.student_id
--     join scores s on u.id = s.student_id where s.teacher_id = tsl.teacher_id;
--   grant select on public.students_with_teams, public.teacher_student_performance to anon;

begin;

-- 1) فيوّان بملكية المالك (owner rights) كانوا بيكشفوا users.email لأي حد معاه مفتاح anon،
--    ومن غير أي علاقة بصلاحيات الجدول. بنمرّر البريد من الدالة المحكومة user_email() بدل العمود.
create or replace view public.students_with_teams as
select ss.id as enrollment_id,
       ss.subject_id,
       ss.student_id,
       u.name,
       public.user_email(u.id) as email,
       u.avatar_url,
       u.role,
       u.gender,
       u.title_id,
       st.name as team_name,
       st.color as team_color,
       tm.joined_at,
       ss.status,
       ss.created_at as enrolled_at
from public.subject_students ss
join public.users u on ss.student_id = u.id
left join public.team_members tm on ss.student_id = tm.student_id
left join public.subject_teams st on tm.team_id = st.id;

create or replace view public.teacher_student_performance as
select u.id as student_id,
       u.name as student_name,
       public.user_email(u.id) as student_email,
       s.id as score_id,
       s.quiz_id,
       s.quiz_title,
       s.score,
       s.total,
       s.completed_at,
       round(s.score::numeric / nullif(s.total, 0)::numeric * 100::numeric) as percentage
from public.users u
join public.teacher_student_links tsl on u.id = tsl.student_id
join public.scores s on u.id = s.student_id
where s.teacher_id = tsl.teacher_id;

-- anon مالوش لازمة في الفيوّين دول، والدالة المحكومة مش ممنوحة له
revoke all on public.students_with_teams from anon;
revoke all on public.teacher_student_performance from anon;

-- 2) الصلاحية كانت على مستوى الجدول كله (كل الأعمدة)، فسحب صلاحية عمود بس مكانش هيعمل حاجة.
--    بنسحب SELECT الجدولي وندّي الأعمدة الآمنة بس.
revoke select on public.users from authenticated, anon;

grant select (
  id, name, username, role, teacher_code, avatar_url, gender, title_id,
  created_at, updated_at, locale, student_code, account_status, phone_verified,
  auto_payout_enabled, commission_rate, registration_code, previous_teacher_code,
  previous_student_code, previous_registration_code, commission_fixed_amount,
  gateway_fee_teacher_share, phone_confirmed_at, bears_refund_gateway_fee,
  show_email, show_phone, show_stats, profile_visibility
) on public.users to authenticated, anon;

commit;
