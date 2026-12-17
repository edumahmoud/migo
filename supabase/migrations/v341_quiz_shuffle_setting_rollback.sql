-- Rollback for v341: the column goes, and the student view falls back to
-- shuffling every quiz (its behaviour before the setting existed).

begin;

alter table public.quizzes drop column if exists shuffle_questions;

commit;
