/**
 * Join-by-code outcome (v256).
 *
 * A course code used to enrol an ACTIVE student straight into the course with
 * status 'approved' — no order, no payment, full access. Pending students are
 * blocked by the v68 guard, so the hole only opened for accounts that were
 * already active, which is exactly the population that can pay.
 *
 * The paid path is the same one the activation screen and the available-courses
 * dialog already use: create a pending order, then pay. So a paid course must
 * never be enrolled by a code alone; only a free course (price 0) may be.
 *
 * Existing enrolments are never touched: a student who is already enrolled
 * (any status) keeps exactly what they have.
 */

export type JoinByCodeOutcome =
  | { kind: 'already_enrolled'; status: string }
  | { kind: 'payment_required' }
  | { kind: 'free_enroll' };

export interface JoinByCodeInput {
  /** subject price as stored server-side (the client can never supply it) */
  price: number | null | undefined;
  /** the student's existing enrolment status for this subject, if any */
  existingStatus?: string | null;
}

export function decideJoinByCode(input: JoinByCodeInput): JoinByCodeOutcome {
  const existing = (input.existingStatus ?? '').trim();
  if (existing) return { kind: 'already_enrolled', status: existing };

  const price = Number(input.price ?? 0);
  if (Number.isFinite(price) && price > 0) return { kind: 'payment_required' };

  return { kind: 'free_enroll' };
}
