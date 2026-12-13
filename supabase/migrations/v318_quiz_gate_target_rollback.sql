-- Rollback for v318.
drop index if exists public.quizzes_unit_id_idx;
drop index if exists public.quizzes_lesson_id_idx;
alter table public.quizzes
  drop column if exists unit_id,
  drop column if exists lesson_id;
