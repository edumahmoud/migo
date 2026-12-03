-- v220: close two direct-PostgREST holes found in the RLS audit
--
-- The audit (v219 follow-up) confirmed the mfa_required_aal2 policies are
-- RESTRICTIVE (working as designed) and that orders/payments/
-- financial_ledger/scores/messages/conversations are properly scoped.
-- Two real holes remain, both reachable with the anon key + any user JWT,
-- bypassing the app server entirely:
--
--   1. notifications INSERT allowed ANY authenticated user to create a
--      notification for ANY user_id (with_check was merely
--      auth.uid() IS NOT NULL) — fake/phishing notifications straight
--      into anyone's bell. Now: self-notifications, or staff roles
--      (teacher/admin/superadmin/registration_agent) notifying others
--      (covers the teams-tab teacher fallback; server-side flows use the
--      service role and are unaffected).
--
--   2. subject_students "Insert enrollment" allowed a student to insert
--      an enrollment row for THEMSELVES (student_id = auth.uid()).
--      subject_students.status defaults to 'approved', so this was free
--      course enrollment with no payment. No client code path inserts
--      enrollments directly (activation/checkout go through server API
--      routes with the service role), so the self-enroll branch is
--      removed; subject teachers keep their direct-insert ability.
--
-- Rollback: see v220_rls_hardening_rollback.sql

DROP POLICY IF EXISTS "System can create notifications" ON public.notifications;
CREATE POLICY "System can create notifications" ON public.notifications
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = auth.uid()
        AND u.role IN ('teacher', 'admin', 'superadmin', 'registration_agent')
    )
  );

DROP POLICY IF EXISTS "Insert enrollment" ON public.subject_students;
CREATE POLICY "Insert enrollment" ON public.subject_students
  FOR INSERT TO authenticated
  WITH CHECK (subject_id IN (SELECT get_teacher_subject_ids(auth.uid())));
