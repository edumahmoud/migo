-- Rollback of v314: drop the default-plan mark.
DROP TRIGGER IF EXISTS trg_subject_plan_single_default ON public.subject_subscription_plans;
DROP FUNCTION IF EXISTS public.subject_plan_single_default();
DROP INDEX IF EXISTS public.uq_subject_plans_one_default;
ALTER TABLE public.subject_subscription_plans DROP COLUMN IF EXISTS is_default;
