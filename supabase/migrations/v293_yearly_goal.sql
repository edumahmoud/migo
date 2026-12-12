-- v293: the yearly goal, next to the monthly one
--
-- The admin sets a monthly target and a yearly target; each one shows its own
-- progress (this calendar month, this calendar year). Same mode switch decides
-- whether the targets are money or students.

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS goal_yearly_revenue NUMERIC(12, 2);

ALTER TABLE public.institution_settings
  ADD COLUMN IF NOT EXISTS goal_yearly_students INTEGER;
