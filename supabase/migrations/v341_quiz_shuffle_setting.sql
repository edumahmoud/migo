-- ============================================================
-- v341: the quiz shuffle setting is stored on the quiz
-- ============================================================
-- The editor has had a shuffle switch for a while, but it only ever lived in
-- React state: the save payload excluded it on purpose ("shuffle_questions is
-- NOT a DB column"), so it reset to on every reload, and the student view
-- shuffled every quiz unconditionally regardless of what the teacher chose.
--
-- Default true is the behaviour that exists today (quiz-view shuffles on first
-- load), so adding the column changes nothing for an existing quiz. From here the
-- student view shuffles only when the quiz says so.
--
-- Grading is unaffected: answers are matched by a stable question id derived from
-- the stored position and the question's text (src/lib/quiz-question-id.ts), so a
-- shuffled attempt grades exactly like an unshuffled one.
-- ============================================================

begin;

alter table public.quizzes
  add column if not exists shuffle_questions boolean not null default true;

comment on column public.quizzes.shuffle_questions is
  'Show the questions in a per-attempt shuffled order. Read by quiz-view; the answer key stays server-side.';

commit;
