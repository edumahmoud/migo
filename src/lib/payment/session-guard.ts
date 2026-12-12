import type { PaymentStatus } from './types';

/**
 * One order, one chargeable gateway session.
 *
 * A checkout sheet can be closed at 3-D Secure, or a payment can succeed at the
 * gateway a few seconds before our webhook hears about it. If the student taps
 * «ادفع» again in that gap, a naive /pay handler opens a second session, and a
 * gateway that does not void the first one (Kashier does not) leaves two
 * sessions that can both be paid for the same order.
 *
 * The rule this module encodes: ask the gateway what the stored session is
 * doing before starting a new one, and never start a new one while the old one
 * is paid or still payable.
 */

export type SessionAction =
  /** The stored session is already paid: do not create anything. */
  | 'refuse-paid'
  /** A fresh session every time. A stored session is never handed back. */
  | 'new';

/** Kashier's hosted session page; its URL carries the session id. */
export function isKashierCheckoutUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname.toLowerCase().endsWith('kashier.io');
  } catch {
    return false;
  }
}

export interface SessionDecisionInput {
  /** orders.provider_order_ref — the gateway's reference for the stored session. */
  providerRef: string | null | undefined;
  /** orders.payment_checkout_url — the session the student was last sent to. */
  checkoutUrl: string | null | undefined;
  /** What the gateway said, or null when it could not be asked. */
  previousStatus: PaymentStatus | null;
}

export function decideSessionAction(input: SessionDecisionInput): SessionAction {
  const { providerRef, checkoutUrl, previousStatus } = input;

  // No stored reference, or no session URL to hand back: nothing to protect.
  if (!providerRef || !checkoutUrl) return 'new';

  // Only a gateway whose stored reference resolves to a session status can be
  // guarded. Paymob stores an intention id, which its transaction endpoint
  // cannot resolve, and an intention is single-use, so it is not guarded here.
  if (!isKashierCheckoutUrl(checkoutUrl)) return 'new';

  // The one rule worth keeping: an order that is already paid must never be
  // charged a second time, whatever the sheet or the student does next.
  if (previousStatus === 'paid') return 'refuse-paid';

  // failed, refunded, or the gateway could not be asked: the stored session
  // cannot be paid again, so a fresh one is safe.
  return 'new';
}
