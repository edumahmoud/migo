/**
 * Admin-granted enrolments (v259).
 *
 * An administrator can hand a student a course with no order and no payment:
 * a scholarship, a compensation, a fix for a payment that went wrong outside
 * the gateway. Unlike a teacher's hand-added enrolment, this one is decided by
 * the administrator who creates it, so it is approved immediately — the grant
 * IS the approval.
 *
 * The method is recorded separately (`admin_grant`) so a granted seat is never
 * confused with a paid one (`self_paid`), a teacher's hand-add (`teacher_add`)
 * or an agent registration (`agent_register`).
 */

export const ADMIN_GRANT_METHOD = 'admin_grant';

/** A grant never carries a price and never renews. */
export const ADMIN_GRANT_ROW = {
  status: 'approved',
  enrollment_method: ADMIN_GRANT_METHOD,
  monthly_price: 0,
  next_billing_at: null,
  current_period_end: null,
} as const;

/** What the student is told when an administrator grants them a course. */
export const ADMIN_GRANT_NOTE = 'تم منحك هذا المقرر من إدارة المنصة.';

export function normalizeCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase();
}
