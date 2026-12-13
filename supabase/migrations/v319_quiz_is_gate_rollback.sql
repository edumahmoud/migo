-- Rollback for v319.
drop index if exists public.quizzes_is_gate_idx;
alter table public.quizzes drop column if exists is_gate;
