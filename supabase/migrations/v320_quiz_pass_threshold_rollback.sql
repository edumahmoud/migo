-- Rollback for v320.
alter table public.quizzes drop constraint if exists quizzes_pass_threshold_check;
alter table public.quizzes drop column if exists pass_threshold;
