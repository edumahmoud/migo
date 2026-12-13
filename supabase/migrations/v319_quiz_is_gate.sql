-- v319: the gate flag itself.
--
-- «اختبار البوابة» has been in the quiz editor since v63, but quizzes.is_gate was never a column,
-- so the switch could be set in the form and was dropped on save, and nothing could read it.
-- The gate controls added in v316 (gate_mode) and v318 (lesson_id / unit_id) are useless without it.
--
-- Existing quizzes are not gates: default false keeps today's behaviour until a teacher says so.
--
-- Rollback: v319_quiz_is_gate_rollback.sql

alter table public.quizzes
  add column if not exists is_gate boolean not null default false;

create index if not exists quizzes_is_gate_idx on public.quizzes (subject_id) where is_gate;
