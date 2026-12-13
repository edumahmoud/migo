-- v314: a teacher marks ONE plan as the course's default plan.
--
-- Until now the course's price was "the first active plan by sort_order" — a position, not a
-- decision. A teacher who put a 3-day trial first was advertising a free course without meaning
-- to. This adds the decision itself: one plan per course can be marked as the default, the card,
-- the edit dialog and checkout all read it, and a course with no mark keeps today's rule so
-- nothing changes for existing courses.
--
-- The one-default-per-course rule is enforced here, not only in the form: a partial unique index
-- makes a second default impossible, and the trigger clears the previous one when a plan is
-- marked, so "switching" is a single statement that cannot leave two.
--
-- ROLLBACK: see supabase/migrations/v314_default_subject_plan_rollback.sql

ALTER TABLE public.subject_subscription_plans
  ADD COLUMN IF NOT EXISTS is_default BOOLEAN NOT NULL DEFAULT false;

-- At most one default per course.
CREATE UNIQUE INDEX IF NOT EXISTS uq_subject_plans_one_default
  ON public.subject_subscription_plans(subject_id)
  WHERE is_default;

CREATE OR REPLACE FUNCTION public.subject_plan_single_default() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.is_default THEN
    UPDATE public.subject_subscription_plans
       SET is_default = false, updated_at = now()
     WHERE subject_id = NEW.subject_id
       AND id <> NEW.id
       AND is_default;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_subject_plan_single_default ON public.subject_subscription_plans;
CREATE TRIGGER trg_subject_plan_single_default
  BEFORE INSERT OR UPDATE OF is_default ON public.subject_subscription_plans
  FOR EACH ROW EXECUTE FUNCTION public.subject_plan_single_default();

COMMENT ON COLUMN public.subject_subscription_plans.is_default IS
  'The plan the course is priced by. One per course (partial unique index); no mark means the first active plan by sort_order, as before.';
