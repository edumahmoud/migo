/**
 * One rule for what a course costs.
 *
 * The course list badge, the order creation and the checkout label all have to
 * agree. They did not: a course with a 950 EGP custom plan showed a "مجاني"
 * badge because the badge read the legacy `subjects.price` column, which is 0
 * on every course that prices through plans.
 *
 * The rule:
 *   - a course with no plan rows keeps the legacy `subjects.price` (old courses
 *     still price that way, and a 0 there is a genuinely free course);
 *   - a course with plan rows prices ONLY from its active plans — a 0 in the
 *     legacy column cannot make it free;
 *   - a course whose plans are all deactivated is not free and not for sale.
 *     It is `unavailable`, never a 0-amount order.
 */

export interface PlanPriceRow {
  id: string;
  price: number | string | null;
  is_active?: boolean | null;
  /** The plan the teacher marked as the course's default. One per course, set in the plan editor. */
  is_default?: boolean | null;
  period_type?: string | null;
  duration_days?: number | null;
  period_label?: string | null;
}

export type CoursePriceSource = 'plan' | 'legacy' | 'unavailable';

export interface CoursePrice {
  /** Where the number comes from: an active plan, the legacy column, or nowhere. */
  source: CoursePriceSource;
  /** The amount a student pays for the default plan. 0 when unavailable. */
  price: number;
  /** The plan the price came from, if any. */
  plan: PlanPriceRow | null;
}

/** Coerce a numeric column that may arrive as a string from PostgREST. */
function amount(v: number | string | null | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** A plan row is active unless it says otherwise; a null flag means active. */
function isActive(p: PlanPriceRow): boolean {
  return p.is_active !== false;
}

/**
 * Resolve what a course costs.
 *
 * `plans` should be every plan row of the course, in display order (sort_order).
 * The plan marked `is_default` is the one the course is priced by; with no mark the first
 * active plan stands in, which is how every course behaved before the mark existed.
 */
export function resolveCoursePrice(
  subjectPrice: number | string | null | undefined,
  plans: PlanPriceRow[] | null | undefined,
): CoursePrice {
  const rows = plans ?? [];

  if (rows.length === 0) {
    return { source: 'legacy', price: amount(subjectPrice), plan: null };
  }

  const active = rows.filter(isActive);
  if (active.length === 0) {
    return { source: 'unavailable', price: 0, plan: null };
  }

  // The plan the teacher marked wins. A marked plan that has since been switched off does not:
  // a disabled plan is not for sale, so the next active one stands in until the teacher marks another.
  const chosen = active.find((p) => p.is_default === true) ?? active[0];
  return { source: 'plan', price: amount(chosen.price), plan: chosen };
}

export type CoursePriceBadge = 'free' | 'paid' | 'unavailable';

/**
 * What the course card should say. `unavailable` covers the case the badge used
 * to lie about: plans exist but every one is switched off, so the course cannot
 * be bought at any price and is certainly not free.
 */
export function coursePriceBadge(
  subjectPrice: number | string | null | undefined,
  plans: PlanPriceRow[] | null | undefined,
): CoursePriceBadge {
  const resolved = resolveCoursePrice(subjectPrice, plans);
  if (resolved.source === 'unavailable') return 'unavailable';
  return resolved.price > 0 ? 'paid' : 'free';
}

/**
 * How the checkout names the subscription the student is buying.
 *
 * Orders snapshot the plan's `plan_duration_days` but not its period label, so
 * the label is derived from the duration the student is actually buying. A
 * custom 120-day plan must never be called a monthly subscription.
 */
export type SubscriptionLabel =
  | { kind: 'named'; name: string }
  | { kind: 'monthly' }
  | { kind: 'yearly' }
  | { kind: 'custom'; days: number };

/**
 * The label to show, in the order the teacher's own words deserve: a plan the
 * teacher named is shown by that name; an unnamed plan is shown by its
 * duration, so a 120-day plan reads as 120 days and never as monthly.
 */
export function subscriptionLabelFor(
  planLabel: string | null | undefined,
  durationDays: number | null | undefined,
): SubscriptionLabel {
  const name = (planLabel ?? '').trim();
  if (name) return { kind: 'named', name };
  return subscriptionLabel(durationDays);
}

export function subscriptionLabel(durationDays: number | null | undefined): SubscriptionLabel {
  const days = Math.round(amount(durationDays));
  if (days === 30) return { kind: 'monthly' };
  if (days === 365) return { kind: 'yearly' };
  return { kind: 'custom', days };
}

/**
 * Can an existing pending order still be paid?
 *
 * The teacher's off-switch stops new sales. It also stops a sale in flight:
 * paying a pending order whose plan has since been switched off would charge a
 * price the teacher has withdrawn. The order stays pending and visible to both
 * sides, so nothing is silently cancelled and nothing is charged.
 */
export type OrderPayable =
  | { payable: true }
  | { payable: false; reason: 'plan_inactive'; message: string };

export const PLAN_INACTIVE_MESSAGE =
  'الخطة التي اخترتها لم تعد متاحة — لم يتم خصم أي مبلغ. تواصل مع المعلم لتفعيلها أو اختر خطة أخرى.';

export function checkOrderPayable(plan: PlanPriceRow | null | undefined): OrderPayable {
  // No plan snapshot (a legacy priced course, or an order created before plans
  // existed): nothing to check, the order is payable as it always was.
  if (!plan) return { payable: true };
  if (isActive(plan)) return { payable: true };
  return { payable: false, reason: 'plan_inactive', message: PLAN_INACTIVE_MESSAGE };
}
