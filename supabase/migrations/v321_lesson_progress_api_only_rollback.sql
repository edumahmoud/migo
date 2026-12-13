-- Rollback for v321: restore the two student write policies v100 created.
create policy "Students can insert own lesson progress" on public.lesson_progress
  for insert with check (auth.uid() = student_id);

create policy "Students can update own lesson progress" on public.lesson_progress
  for update using (auth.uid() = student_id);
