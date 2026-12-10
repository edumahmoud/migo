/**
 * Whether a pending order should appear in the teacher's pending list.
 *
 * An order is created the moment the student taps «اشتراك», before any money
 * moves. Showing it to the teacher then means the teacher sees a request that
 * the student may never pay for. So an order becomes visible only once the
 * student has actually started a payment attempt.
 *
 * Two exceptions are real requests from the start:
 *   - a free order (there is nothing to pay, it needs the teacher's approval),
 *   - an order the student asked to activate manually.
 */
export interface TeacherOrderVisibilityInput {
  provider?: string | null;
  payment_attempt_at?: string | null;
}

export function isTeacherVisibleOrder(
  order: TeacherOrderVisibilityInput,
  hasManualActivationRequest: boolean,
): boolean {
  if (hasManualActivationRequest) return true;
  if (order.provider === 'free') return true;
  return Boolean(order.payment_attempt_at);
}
