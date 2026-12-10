/**
 * One live gateway session per order.
 *
 * Every call to /pay used to clear the order's reference and ask Paymob for a
 * brand new intention. Two of those sessions can both be paid, so a student who
 * reopened the payment sheet could be charged twice for one order. A card
 * attempt is now reused for a short window: the student lands back on the same
 * Paymob page instead of a second chargeable session.
 *
 * The window is deliberately short: Paymob's intention element answers
 * `Intention Expired` (410) well inside ten minutes, so a session reused at the
 * old ten-minute edge was already dead and the form could never draw. Two
 * minutes keeps the double-charge guard while staying inside the gateway's
 * lifetime.
 */
export const PAYMENT_ATTEMPT_REUSE_MS = 2 * 60_000;

export function shouldReuseAttempt(input: {
  checkoutUrl?: string | null;
  attemptAt?: string | null;
  attemptMethod?: string | null;
  requestedMethod: string;
  now?: number;
}): boolean {
  const url = (input.checkoutUrl ?? '').trim();
  if (!url) return false;
  // Only card sessions are reused: a wallet attempt's URL is an approval page
  // tied to the number typed in that attempt, and Fawry codes are single-use.
  if (input.requestedMethod !== 'card' || (input.attemptMethod ?? '') !== 'card') return false;
  if (!input.attemptAt) return false;
  const at = new Date(input.attemptAt).getTime();
  if (!Number.isFinite(at)) return false;
  const now = input.now ?? Date.now();
  const age = now - at;
  if (age < 0) return false;
  return age < PAYMENT_ATTEMPT_REUSE_MS;
}
