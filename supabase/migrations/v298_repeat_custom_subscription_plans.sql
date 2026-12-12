-- Keep one standard plan per course without limiting the number of custom plans.
BEGIN;
SET LOCAL lock_timeout = '3s';
CREATE UNIQUE INDEX IF NOT EXISTS subject_subscription_plans_unique_standard_type
  ON public.subject_subscription_plans (subject_id, period_type)
  WHERE period_type IN ('monthly', 'term', 'yearly');
ALTER TABLE public.subject_subscription_plans
  DROP CONSTRAINT IF EXISTS subject_subscription_plans_subject_id_period_type_key;
COMMIT;
