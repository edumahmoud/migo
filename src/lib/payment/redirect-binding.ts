/**
 * Redirect → order binding (v255).
 *
 * A valid gateway signature on the redirect params proves the params came
 * from the gateway. It does NOT prove they belong to the order the client
 * asked us to verify: the same signed redirect can be replayed against any
 * other pending order of the same student.
 *
 * That is exactly how order 36076064 (350 EGP, كيمياء) was activated for
 * free on 2026-12-08: Paymob had no transaction for its order ref
 * (672922165), the code fell back to the signed redirect, took the
 * transaction id of the *other* order's 500 EGP payment (590725063) from
 * the params, and wrote `<txn>:<orderId>` into payments + financial_ledger.
 *
 * So before a signed redirect may activate anything, it must be bound:
 *   1. the order ref carried by the redirect must be one of the refs of the
 *      order(s) being activated (the order itself, or a sibling in the same
 *      checkout_session_id — a multi-subject cart is one payment),
 *   2. the amount carried by the redirect must equal the amount of the
 *      order(s) being activated, to the piastre.
 *
 * Anything else is a replay and must stay pending.
 */

export type RedirectBindingFailure =
  | 'order_ref_missing'
  | 'order_ref_mismatch'
  | 'amount_missing'
  | 'amount_mismatch';

export interface RedirectBindingInput {
  /** order ref inside the signed redirect (Paymob: `order`) */
  signedOrderRef: string | null | undefined;
  /** amount inside the signed redirect, in piastres/cents */
  signedAmountCents: number | null | undefined;
  /** every order ref that may legitimately back this activation */
  expectedOrderRefs: Array<string | null | undefined>;
  /** the amount we are about to record as paid, in piastres/cents */
  expectedAmountCents: number;
}

export interface BindingOrder {
  provider_order_ref: string | null | undefined;
  grand_total: number | null | undefined;
  amount: number;
}

/**
 * The order refs and amount a signed redirect must match before it may
 * activate `order`. A multi-subject cart is ONE payment: when the order
 * belongs to a checkout session, the session's other orders and the session
 * total are allowed, because that is what the gateway signed.
 */
export function expectedBindingFor(
  order: BindingOrder,
  sessionOrders: BindingOrder[] = [],
): { orderRefs: string[]; amountCents: number } {
  const orderRefs: string[] = [order.provider_order_ref ?? ''];
  let amountCents = Math.round(Number(order.grand_total ?? order.amount) * 100);

  if (sessionOrders.length === 0) return { orderRefs, amountCents };

  for (const sibling of sessionOrders) orderRefs.push(sibling.provider_order_ref ?? '');
  const total = sessionOrders.reduce(
    (sum, sibling) => sum + Number(sibling.grand_total ?? sibling.amount),
    0,
  );
  if (total > 0) amountCents = Math.round(total * 100);
  return { orderRefs, amountCents };
}

export type RedirectBindingResult =
  | { ok: true }
  | { ok: false; reason: RedirectBindingFailure };

const clean = (value: string | null | undefined): string => (value ?? '').trim();

export function checkRedirectBinding(input: RedirectBindingInput): RedirectBindingResult {
  const signedRef = clean(input.signedOrderRef);
  if (!signedRef) return { ok: false, reason: 'order_ref_missing' };

  const allowed = new Set(input.expectedOrderRefs.map(clean).filter((ref) => ref.length > 0));
  if (allowed.size === 0) return { ok: false, reason: 'order_ref_mismatch' };
  if (!allowed.has(signedRef)) return { ok: false, reason: 'order_ref_mismatch' };

  const signedCents = Number(input.signedAmountCents);
  if (!Number.isFinite(signedCents) || signedCents <= 0) {
    return { ok: false, reason: 'amount_missing' };
  }
  if (Math.round(signedCents) !== Math.round(input.expectedAmountCents)) {
    return { ok: false, reason: 'amount_mismatch' };
  }

  return { ok: true };
}

/**
 * Error code raised by the `payments` guard trigger when a composite
 * `<txn>:<orderId>` reference is written for an order that is not part of a
 * checkout session. The routes must treat it as a refusal, never as a reason
 * to fall through to the direct-enrollment fallback.
 */
export const COMPOSITE_REF_GUARD_CODE = 'composite_payment_ref_requires_session';

export function isCompositeRefGuardError(err: { message?: string } | null | undefined): boolean {
  return typeof err?.message === 'string' && err.message.includes(COMPOSITE_REF_GUARD_CODE);
}

/**
 * The reference to record for an order paid by `txnId`.
 *
 * A multi-subject cart is ONE gateway payment covering several orders, so each
 * order needs its own `payments` row and the composite `<txn>:<orderId>` form is
 * what keeps `provider_payment_id` unique per order inside the session.
 *
 * A standalone order is one payment for one order: it records the gateway
 * transaction id on its own. The composite form there is what let a replayed
 * redirect write another order's transaction id onto a fresh order, and the
 * `payments` guard (v255) refuses it.
 */
export function paymentRefForOrder(
  txnId: string,
  orderId: string,
  checkoutSessionId: string | null | undefined,
): string {
  const txn = String(txnId).trim();
  return checkoutSessionId ? `${txn}:${orderId}` : txn;
}

/**
 * `payments.provider_payment_id` is UNIQUE. A duplicate means this gateway
 * transaction is already recorded — normally against another order, i.e. a
 * replay. Like the v255 guard refusal, it must never fall through to the
 * direct-enrollment fallback: that would activate the order for free.
 */
export function isDuplicatePaymentRefError(err: { message?: string; code?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '23505') return true;
  const message = typeof err.message === 'string' ? err.message : '';
  return message.includes('23505') || /duplicate key value/i.test(message);
}
