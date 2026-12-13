-- v320: every quiz carries the mark a student has to reach for its gate to open.
--
-- «الحد الأدنى للنجاح» is a plain number the teacher sets in the editor. Integer 0-100, never null:
-- a null would silently mean something nobody chose. Default 60 for new quizzes; production had no
-- quizzes when this was applied, so nothing needed backfilling.
--
-- Rollback: v320_quiz_pass_threshold_rollback.sql

alter table public.quizzes
  add column if not exists pass_threshold integer not null default 60;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'quizzes_pass_threshold_check') then
    alter table public.quizzes
      add constraint quizzes_pass_threshold_check check (pass_threshold between 0 and 100);
  end if;
end $$;
