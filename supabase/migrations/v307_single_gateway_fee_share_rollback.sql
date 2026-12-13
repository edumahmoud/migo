-- Rollback for v307: bring back the refund-fee switch and the view column.
--
-- The switch is re-derived from the percentage: 100 or more means the teacher bore the
-- whole fee, which is what the switch used to say. Percentages that the forward
-- migration wrote (exactly 100 on a row that had none) are cleared back to NULL so the
-- deducted fee row's default applies again. A percentage of 100 that someone set by
-- hand cannot be told apart from a converted switch value; this rollback would clear it
-- too, which is why the forward migration is the one that should stay.

BEGIN;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS bears_refund_gateway_fee boolean NOT NULL DEFAULT false;

UPDATE public.users
SET bears_refund_gateway_fee = (gateway_fee_teacher_share >= 100);

UPDATE public.users
SET gateway_fee_teacher_share = NULL
WHERE gateway_fee_teacher_share = 100
  AND bears_refund_gateway_fee IS TRUE;

COMMENT ON COLUMN public.users.bears_refund_gateway_fee IS
  'v235: does this teacher bear the gateway fee on refunds of their sales.';

DROP VIEW IF EXISTS public.users_safe;

CREATE VIEW public.users_safe
WITH (security_invoker = true) AS
SELECT
  u.id, u.name, u.username, u.role, u.teacher_code, u.avatar_url, u.gender, u.title_id,
  u.created_at, u.updated_at, u.locale, u.student_code, u.account_status, u.phone_verified,
  u.auto_payout_enabled, u.commission_rate, u.registration_code, u.previous_teacher_code,
  u.previous_student_code, u.previous_registration_code, u.commission_fixed_amount,
  u.gateway_fee_teacher_share, u.bears_refund_gateway_fee,
  u.show_email, u.show_phone, u.show_stats, u.profile_visibility,
  public.user_email(u.id) AS email,
  public.user_phone(u.id) AS phone
FROM public.users u;

GRANT SELECT ON public.users_safe TO authenticated;

COMMIT;
