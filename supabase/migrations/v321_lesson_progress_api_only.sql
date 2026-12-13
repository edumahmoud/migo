-- v321: only the server records lesson completion.
--
-- v100 let a student's own session insert and update their lesson_progress rows (RLS WITH CHECK
-- auth.uid() = student_id). That makes completion self-declared: the browser can write "completed"
-- straight to the table and no gate, prerequisite or evidence rule is consulted. The app itself
-- already goes through /api/lessons/[id]/progress, which uses the service role, so those two write
-- policies only ever served a path we do not want.
--
-- Dropped: the INSERT and UPDATE policies. Kept: the SELECT policy, so a student still reads their
-- own progress. Service role bypasses RLS, so the API keeps writing.
--
-- Rollback: v321_lesson_progress_api_only_rollback.sql

drop policy if exists "Students can insert own lesson progress" on public.lesson_progress;
drop policy if exists "Students can update own lesson progress" on public.lesson_progress;
