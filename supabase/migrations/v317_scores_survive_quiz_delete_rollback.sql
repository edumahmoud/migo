-- Rollback for v317_scores_survive_quiz_delete.sql
-- Restores the cascade. Any score rows already detached (quiz_id is null) must be removed first,
-- because the column cannot go back to NOT NULL while they exist.
delete from public.scores where quiz_id is null;
alter table public.scores drop constraint if exists scores_quiz_id_fkey;
alter table public.scores
  add constraint scores_quiz_id_fkey
  foreign key (quiz_id) references public.quizzes(id) on delete cascade;
alter table public.scores alter column quiz_id set not null;
