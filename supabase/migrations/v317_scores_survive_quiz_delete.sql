-- v317: a quiz can be deleted without erasing the results students earned on it.
--
-- Today scores.quiz_id is NOT NULL and its foreign key cascades, so deleting a quiz silently
-- deletes every score row with it — the student's history disappears with the teacher's quiz.
-- The teacher now chooses at delete time: keep the results as history, or erase them. Keeping
-- them needs the column to accept "no quiz" and the key to detach instead of cascade.
--
-- Rollback: v317_scores_survive_quiz_delete_rollback.sql

alter table public.scores alter column quiz_id drop not null;

alter table public.scores drop constraint if exists scores_quiz_id_fkey;

alter table public.scores
  add constraint scores_quiz_id_fkey
  foreign key (quiz_id) references public.quizzes(id) on delete set null;
