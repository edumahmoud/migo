-- v292: the admin's monthly goal
--
-- The admin picks one goal: a monthly platform-profit target in EGP, or a
-- monthly new-student target. The goals screen converts either one into the
-- other using the platform's own measured averages (profit per sale, courses
-- per student, students per teacher, course price). No number here is a guess:
-- when there is not enough data to measure an average, the screen says so.
--
-- One row (institution_settings) holds the goal, like every other platform
-- setting.

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS goal_mode TEXT NOT NULL DEFAULT 'revenue';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'institution_settings_goal_mode_check'
  ) THEN
    ALTER TABLE public.institution_settings
      ADD CONSTRAINT institution_settings_goal_mode_check
      CHECK (goal_mode IN ('revenue', 'students'));
  END IF;
END $$;

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS goal_monthly_revenue NUMERIC(12, 2);

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS goal_monthly_students INTEGER;
