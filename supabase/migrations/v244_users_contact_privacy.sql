-- v244 — keep email and phone out of every authenticated user's reach.
--
-- Today the `authenticated` role has table-level SELECT on public.users. Row
-- level security decides which rows a user may read, but two of those policies
-- are directory policies — "Non-students can find teachers" and "Teachers can
-- search students" — so any signed-in account could page through the whole
-- staff/student directory and read every email and phone number.
--
-- This migration does not change row visibility. It takes the contact columns
-- out of the table grant and exposes them through two security-definer helpers
-- plus a view the app reads instead of the table:
--
--   * own row                      → email, phone
--   * admin / superadmin           → email, phone
--   * related user (can_view_user) → email, phone   (linked teacher↔student,
--                                    same subject, same team, a conversation)
--   * a directory-only row         → email/phone only when that person turned
--                                    show_email / show_phone on
--
-- Apply order matters: this file is additive (helpers + view). The revoke that
-- actually closes the leak is v244b_users_contact_revoke.sql, which must run
-- only after the client reads users_safe.

create or replace function public.user_email(target uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when target is null then null
    when target = auth.uid() then u.email
    when public.is_admin() then u.email
    when public.can_view_user(target) then u.email
    when coalesce(u.show_email, false) then u.email
    else null
  end
  from public.users u
  where u.id = target;
$$;

create or replace function public.user_phone(target uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when target is null then null
    when target = auth.uid() then u.phone
    when public.is_admin() then u.phone
    when public.can_view_user(target) then u.phone
    when coalesce(u.show_phone, false) then u.phone
    else null
  end
  from public.users u
  where u.id = target;
$$;

revoke all on function public.user_email(uuid) from public;
revoke all on function public.user_phone(uuid) from public;
grant execute on function public.user_email(uuid) to authenticated;
grant execute on function public.user_phone(uuid) to authenticated;

-- Same rows the RLS policies already allow (security_invoker keeps them), with
-- the contact columns decided by the helpers above.
create or replace view public.users_safe
with (security_invoker = true) as
select
  u.id,
  u.name,
  u.username,
  u.role,
  u.teacher_code,
  u.avatar_url,
  u.gender,
  u.title_id,
  u.created_at,
  u.updated_at,
  u.locale,
  u.student_code,
  u.account_status,
  u.phone_verified,
  u.auto_payout_enabled,
  u.commission_rate,
  u.registration_code,
  u.previous_teacher_code,
  u.previous_student_code,
  u.previous_registration_code,
  u.commission_fixed_amount,
  u.gateway_fee_teacher_share,
  u.bears_refund_gateway_fee,
  u.show_email,
  u.show_phone,
  u.show_stats,
  u.profile_visibility,
  public.user_email(u.id) as email,
  public.user_phone(u.id) as phone
from public.users u;

grant select on public.users_safe to authenticated;

comment on view public.users_safe is
  'users without the contact columns the table grant exposes; email and phone come from user_email()/user_phone(), which allow own row, admins, related users, and anyone who published the column.';
