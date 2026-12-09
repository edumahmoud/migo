-- v260: allow the admin-granted enrolment method
--
-- The admin «المنح والتفعيل» screen (v259, admin_grant) writes
-- subject_students.enrollment_method = 'admin_grant', but the CHECK added in
-- v64 and widened in v68 only allowed
--   self_join, teacher_add, agent_register, self_paid
-- so every grant failed with a check-constraint violation and the API answered
-- 500 «تعذّر إنشاء المنحة» (found in production on 2026-12-09).
--
-- This is a widening only: every value that was allowed before is still
-- allowed, no row is touched, no data is rewritten.
--
-- Rollback: supabase/rollbacks/v260_subject_students_admin_grant_down.sql
-- (fails if any admin_grant row exists — delete/convert those first).

-- One statement: if the ADD fails, the DROPs roll back with it and the table
-- is never left without a constraint.
ALTER TABLE public.subject_students
  DROP CONSTRAINT IF EXISTS subject_students_enrollment_method_check,
  DROP CONSTRAINT IF EXISTS enrollment_method_check,
  ADD CONSTRAINT subject_students_enrollment_method_check
  CHECK (enrollment_method IN ('self_join', 'teacher_add', 'agent_register', 'self_paid', 'admin_grant'));
