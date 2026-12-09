/**
 * Teacher-added enrolments (v257).
 *
 * A teacher could add a student straight into their course with no order and
 * no payment. That is a legitimate tool — a student paid in cash, a scholarship
 * the teacher promised — but it silently gave full access to a paid course with
 * nobody else looking. The decision the product now makes: a free course still
 * enrols immediately, a paid one lands as `pending` and an administrator has to
 * approve it before the student can open anything.
 */

export type TeacherAddStatus = 'approved' | 'pending';

/** The method recorded on every enrolment a teacher creates by hand. */
export const TEACHER_ADD_METHOD = 'teacher_add';

/**
 * The period a teacher hands out with a hand-added seat.
 *
 * A teacher's add now carries the same period an admin grant does: a calendar
 * month by default, a calendar year, or a number of days. The requested end is
 * written when the teacher adds the student; for a paid course the row waits
 * for an admin, and the period is measured from the approval instead
 * (see `teacherAddApprovalExpiry`).
 */
export function decideTeacherAddStatus(price: number | null | undefined): TeacherAddStatus {
  const value = Number(price ?? 0);
  return Number.isFinite(value) && value > 0 ? 'pending' : 'approved';
}

/** What the student is told while a teacher-added enrolment waits for review. */
export const TEACHER_ADD_PENDING_NOTE =
  'تمت إضافتك إلى المقرر، والاشتراك في انتظار موافقة الإدارة. سيصلك إشعار عند التفعيل.';

/**
 * The expiry a teacher-added row should carry once an administrator approves it.
 *
 * The row was written with the end the teacher asked for at request time. The
 * span between that request and its end is the period the teacher chose, so the
 * same span is applied from the approval instant — a month asked for on Monday
 * and approved on Friday still ends a month after Friday.
 */
export function teacherAddApprovalExpiry(
  row: { enrolled_at?: string | null; grant_expires_at?: string | null },
  approvedAt: Date = new Date(),
): string {
  const requestedEnd = row.grant_expires_at ? Date.parse(row.grant_expires_at) : NaN;
  const requestedStart = row.enrolled_at ? Date.parse(row.enrolled_at) : NaN;
  const fallbackSpan = 30 * 24 * 60 * 60 * 1000;
  const span = Number.isFinite(requestedEnd) && Number.isFinite(requestedStart) && requestedEnd > requestedStart
    ? requestedEnd - requestedStart
    : fallbackSpan;
  return new Date(approvedAt.getTime() + span).toISOString();
}

/**
 * The end a teacher-created seat gets when no period was asked for.
 *
 * A teacher's hand-add used to create a seat with no end at all, so the student
 * card read «دائم». Every teacher-created seat now carries an end: the period
 * the teacher picked, or this default month.
 */
export const DEFAULT_TEACHER_ADD_DAYS = 30;

export function defaultTeacherAddExpiry(startedAt: Date = new Date()): string {
  return new Date(startedAt.getTime() + DEFAULT_TEACHER_ADD_DAYS * 24 * 60 * 60 * 1000).toISOString();
}
