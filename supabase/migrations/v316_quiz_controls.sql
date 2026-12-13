-- v316: the quiz controls the teacher sets, and a server-side record of when an attempt started.
--
-- gate_mode: what a gate quiz blocks once the student has passed it — nothing (warn), the next
-- lesson, or the next unit. Existing quizzes keep 'warn', so nothing changes until a teacher says so.
-- hide_key_on_retake: while a retake is possible the answer key is not sent, so a review cannot be
-- replayed into a perfect score. On by default.
-- enforce_duration: when on, a submit after the quiz's own duration (counted from the attempt start
-- row below) is refused. Off by default for the quizzes that already exist.
-- strict_completion: exact-match grading for completion answers instead of the AI/heuristic path.
-- New quizzes get strict grading; the ones that exist keep the behaviour they had.
-- allow_edit_with_attempts: editing questions after somebody has taken the quiz rewrites what their
-- stored answers mean, so it is blocked unless the teacher explicitly allows it.
--
-- quiz_attempt_starts is the server-side clock: one row per attempt, written when the student opens
-- the quiz, so a duration cannot be reset by reloading the page.
--
-- Rollback: v316_quiz_controls_rollback.sql

alter table public.quizzes
  add column if not exists gate_mode text not null default 'warn',
  add column if not exists hide_key_on_retake boolean not null default true,
  add column if not exists enforce_duration boolean not null default false,
  add column if not exists strict_completion boolean not null default true,
  add column if not exists allow_edit_with_attempts boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'quizzes_gate_mode_check'
  ) then
    alter table public.quizzes
      add constraint quizzes_gate_mode_check check (gate_mode in ('warn', 'next_lesson', 'next_unit'));
  end if;
end $$;

-- The quizzes that already exist keep the grading they had: lenient, AI-assisted.
update public.quizzes set strict_completion = false where strict_completion is true;

create table if not exists public.quiz_attempt_starts (
  id uuid primary key default gen_random_uuid(),
  quiz_id uuid not null references public.quizzes(id) on delete cascade,
  student_id uuid not null references public.users(id) on delete cascade,
  started_at timestamptz not null default now(),
  ends_at timestamptz,
  submitted_at timestamptz
);

create index if not exists quiz_attempt_starts_lookup
  on public.quiz_attempt_starts (quiz_id, student_id, started_at desc);

alter table public.quiz_attempt_starts enable row level security;
revoke all on public.quiz_attempt_starts from anon, authenticated;
