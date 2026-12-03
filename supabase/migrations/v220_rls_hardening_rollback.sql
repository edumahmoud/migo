-- Rollback for v220_rls_hardening.sql — restores the original policies.

DROP POLICY IF EXISTS "System can create notifications" ON public.notifications;
CREATE POLICY "System can create notifications" ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Insert enrollment" ON public.subject_students;
CREATE POLICY "Insert enrollment" ON public.subject_students
  FOR INSERT TO authenticated
  WITH CHECK (
    (subject_id IN (SELECT get_teacher_subject_ids(auth.uid())))
    OR (student_id = auth.uid())
  );
