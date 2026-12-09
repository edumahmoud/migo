-- Rollback for v260: put the enrolment-method CHECK back to the four values
-- that existed before the admin grant.
--
-- This fails if any row still carries enrollment_method = 'admin_grant'.
-- That is deliberate: convert or delete those rows first, then run this.

BEGIN;

ALTER TABLE public.subject_students
  DROP CONSTRAINT IF EXISTS subject_students_enrollment_method_check;

ALTER TABLE public.subject_students
  ADD CONSTRAINT subject_students_enrollment_method_check
  CHECK (enrollment_method IN ('self_join', 'teacher_add', 'agent_register', 'self_paid'));

COMMIT;
