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

export function decideTeacherAddStatus(price: number | null | undefined): TeacherAddStatus {
  const value = Number(price ?? 0);
  return Number.isFinite(value) && value > 0 ? 'pending' : 'approved';
}

/** What the student is told while a teacher-added enrolment waits for review. */
export const TEACHER_ADD_PENDING_NOTE =
  'تمت إضافتك إلى المقرر، والاشتراك في انتظار موافقة الإدارة. سيصلك إشعار عند التفعيل.';
