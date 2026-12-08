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

/**
 * The price a student would actually pay to subscribe right now (v257).
 *
 * `subjects.price` alone is not the answer: a course can be created with a 0
 * headline price and sell only through its subscription plans, and a paid
 * course can carry a genuinely free plan. The order flow already prices from
 * the plan when one is selected, so join-by-code must use the same source —
 * the cheapest active plan — or a 0 headline price becomes a free door into a
 * paid course.
 */
export interface EffectiveJoinPriceInput {
  /** subjects.price as stored server-side */
  subjectPrice: number | null | undefined;
  /** the subject's subscription plans (active ones only, ideally) */
  plans?: Array<{ price?: number | null; is_active?: boolean | null }> | null;
}

export function effectiveJoinPrice(input: EffectiveJoinPriceInput): number {
  const activePrices = (input.plans ?? [])
    .filter((p) => p?.is_active !== false)
    .map((p) => Number(p?.price ?? NaN))
    .filter((price) => Number.isFinite(price) && price >= 0);
  if (activePrices.length > 0) return Math.min(...activePrices);
  const base = Number(input.subjectPrice ?? 0);
  return Number.isFinite(base) && base > 0 ? base : 0;
}
