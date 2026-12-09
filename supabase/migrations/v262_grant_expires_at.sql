-- v262: an admin grant is a month of access, not a permanent seat.
--
-- `subject_students.grant_expires_at` records when a granted seat runs out. It is
-- set only for `admin_grant` rows (granted_at + 1 calendar month) and stays NULL
-- for paid, teacher-added and agent seats, which keep their own lifecycle
-- (next_billing_at / current_period_end). A daily cron closes the rows whose
-- grant has expired, which is what returns the course to "available to
-- subscribe" for the student.
--
-- Additive and nullable: no existing row changes, and the rollback only drops
-- the column.

ALTER TABLE public.subject_students
  ADD COLUMN IF NOT EXISTS grant_expires_at timestamptz;

COMMENT ON COLUMN public.subject_students.grant_expires_at IS
  'Admin grants only: when the granted access ends (granted_at + 1 calendar month). NULL for paid/teacher/agent seats.';

-- The cron scans open grants by expiry; partial index keeps it off the full table.
CREATE INDEX IF NOT EXISTS subject_students_grant_expiry_idx
  ON public.subject_students (grant_expires_at)
  WHERE grant_expires_at IS NOT NULL;

-- Backfill: any grant that predates this migration gets its month counted from
-- the day it was granted, so no old grant stays permanent by accident.
UPDATE public.subject_students
   SET grant_expires_at = COALESCE(enrolled_at, current_period_start, now()) + interval '1 month'
 WHERE enrollment_method = 'admin_grant'
   AND grant_expires_at IS NULL;
