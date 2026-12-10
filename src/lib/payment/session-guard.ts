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
 *
 * Two things the answer must distinguish, because they call for opposite
 * actions:
 *   - the gateway said the session is still pending → hand it back;
 *   - we could not ask (network, wrong id, gateway error) → start a new one.
 * Treating "could not ask" as "pending" parks the student on a dead session
 * forever, which is exactly what happened before this rule existed.
 */

export type SessionAction =
  /** The stored session is already paid: do not create anything. */
  | 'refuse-paid'
  /** The stored session is still payable: hand the same one back. */
  | 'reuse'
  /** Nothing payable is stored: a fresh session is safe. */
  | 'new';

/** What we know about the stored session. */
export type PreviousSessionStatus = PaymentStatus | 'unknown' | null;

/** A session older than this is not offered again even if the gateway still says pending. */
export const MAX_REUSE_AGE_MS = 15 * 60_000;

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
  /** What the gateway said, or 'unknown' when it could not be asked. */
  previousStatus: PreviousSessionStatus;
  /** How long ago the stored attempt was started. */
  attemptAgeMs?: number | null;
  /** Override for tests. */
  maxReuseAgeMs?: number;
}

export function decideSessionAction(input: SessionDecisionInput): SessionAction {
  const { providerRef, checkoutUrl, previousStatus } = input;

  // No stored reference, or no session URL to hand back: nothing to protect.
  if (!providerRef || !checkoutUrl) return 'new';

  // Only a gateway whose stored reference resolves to a session status can be
  // guarded. Paymob stores an intention id, which its transaction endpoint
  // cannot resolve, and an intention is single-use, so it is not guarded here.
  if (!isKashierCheckoutUrl(checkoutUrl)) return 'new';

  // We could not ask: a fresh session is the only safe move.
  if (!previousStatus || previousStatus === 'unknown') return 'new';

  if (previousStatus === 'paid') return 'refuse-paid';

  if (previousStatus === 'pending') {
    // An old pending session is not offered again: Kashier keeps a session
    // payable for a long time, and handing back a stale one strands the student
    // on a page that may never complete.
    const maxAge = input.maxReuseAgeMs ?? MAX_REUSE_AGE_MS;
    const age = input.attemptAgeMs;
    if (typeof age === 'number' && age > maxAge) return 'new';
    return 'reuse';
  }

  // failed, refunded: the stored session cannot be paid again.
  return 'new';
}
