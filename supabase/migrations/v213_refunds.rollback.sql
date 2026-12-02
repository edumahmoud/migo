DROP FUNCTION IF EXISTS public.apply_refund_recoveries(uuid, uuid, numeric);
DROP FUNCTION IF EXISTS public.finalize_refund(uuid, text);
DROP TABLE IF EXISTS public.refund_recoveries;
DROP TABLE IF EXISTS public.refunds;
ALTER TABLE public.teacher_payouts DROP COLUMN IF EXISTS refund_deduction;
