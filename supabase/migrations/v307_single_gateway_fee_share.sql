-- v307 - one gateway-fee setting: the percentage of the fee the teacher bears.
--
-- APPLIED WITH the deploy that stops reading the old switch.
--
-- There used to be two settings for the same thing: the percentage
-- (users.gateway_fee_teacher_share, with the deducted fee row's teacher_share_percent
-- as its default) and a separate on/off switch for refunds
-- (users.bears_refund_gateway_fee, v235). They could disagree, and the switch said
-- nothing about the share of the fee on a sale.
--
-- Now there is one number: the percentage the teacher bears, the platform carrying the
-- rest. 0 = the platform carries it all, 100 = the teacher carries it all, anything in
-- between splits the fee on that percentage — on the sale and on a refund alike.
--
-- The switch is carried into that percentage before it is dropped: a teacher who was
-- set to bear the fee gets 100 where no percentage had been set, so no configuration is
-- lost. An explicit percentage always wins over the switch: it is the number that moves
-- money on every sale, and the switch never overrode it.

BEGIN;

UPDATE public.users
SET gateway_fee_teacher_share = 100,
    updated_at = now()
WHERE bears_refund_gateway_fee IS TRUE
  AND gateway_fee_teacher_share IS NULL;

-- users_safe reads the column, so the view is rebuilt without it.
DROP VIEW IF EXISTS public.users_safe;

ALTER TABLE public.users DROP COLUMN IF EXISTS bears_refund_gateway_fee;

CREATE VIEW public.users_safe
WITH (security_invoker = true) AS
SELECT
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
  u.show_email,
  u.show_phone,
  u.show_stats,
  u.profile_visibility,
  public.user_email(u.id) AS email,
  public.user_phone(u.id) AS phone
FROM public.users u;

GRANT SELECT ON public.users_safe TO authenticated;

COMMENT ON VIEW public.users_safe IS
  'users without the contact columns the table grant exposes; email and phone come from user_email()/user_phone(), which allow own row, admins, related users, and anyone who published the column.';

COMMIT;
