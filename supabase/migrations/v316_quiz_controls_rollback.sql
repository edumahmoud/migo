-- Rollback for v316_quiz_controls.sql
drop table if exists public.quiz_attempt_starts;
alter table public.quizzes drop constraint if exists quizzes_gate_mode_check;
alter table public.quizzes
  drop column if exists gate_mode,
  drop column if exists hide_key_on_retake,
  drop column if exists enforce_duration,
  drop column if exists strict_completion,
  drop column if exists allow_edit_with_attempts;
