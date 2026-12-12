-- Fails without removing any data if a subject already has multiple custom plans.
BEGIN;
ALTER TABLE public.subject_subscription_plans
  ADD CONSTRAINT subject_subscription_plans_subject_id_period_type_key UNIQUE (subject_id, period_type);
DROP INDEX public.subject_subscription_plans_unique_standard_type;
COMMIT;
