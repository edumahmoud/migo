-- v258: every teacher-created seat ends.
--
-- Before this, a seat a teacher added by hand (enrollment_method = 'teacher_add')
-- was written with no end at all, so the student's course card read «دائم» and
-- nothing ever closed the seat. The write paths now set grant_expires_at; this
-- backfills the rows that were created before that.
--
-- Only rows that carry no end are touched, and only the columns needed to give
-- them one: the seat keeps its status, its enrollment_method and its dates.

-- A seat that has already been sitting for months must not be handed an end in
-- the past: the expiry cron would close it and the student would lose access
-- the moment this runs. So the end is at least a full period from now, which
-- gives the teacher a month to renew.
UPDATE subject_students
SET grant_expires_at = GREATEST(
      COALESCE(enrolled_at, created_at, now()) + INTERVAL '30 days',
      now() + INTERVAL '30 days'
    )
WHERE enrollment_method = 'teacher_add'
  AND grant_expires_at IS NULL;

-- An approved seat with a period must also carry next_billing_at, otherwise
-- subject_students_period_required_check rejects the row.
UPDATE subject_students
SET current_period_end = grant_expires_at,
    next_billing_at = grant_expires_at
WHERE enrollment_method = 'teacher_add'
  AND status = 'approved'
  AND current_period_end IS NULL
  AND grant_expires_at IS NOT NULL;
