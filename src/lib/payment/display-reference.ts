/**
 * One rule for "what reference do we show a person".
 *
 * A student's receipt, a teacher's statement and a refund record all want the
 * same thing: the reference the gateway itself issued, or nothing at all. Our
 * own bookkeeping ids (order ids, session ids, fallback markers) are not
 * gateway references — showing them invites someone to quote a number to
 * support that the gateway has never seen.
 */

/** Prefixes that mark a reference as ours, not the gateway's. */
export const INTERNAL_REFERENCE_PREFIXES = [
  'order_',
  'free_',
  'manual_',
  'force_',
  'backfill_',
  'verify_',
  'gateway_',
  'internal:',
  'redirect_',
  'timefallback_',
  'sess_',
  'fallback_',
  'pi_test_',
  'pi_live_',
];

export function isInternalReference(ref: string | null | undefined): boolean {
  const value = (ref ?? '').trim().toLowerCase();
  if (!value) return true;
  return INTERNAL_REFERENCE_PREFIXES.some((p) => value.startsWith(p));
}

/**
 * The gateway reference to display, or null when we do not have one.
 * Paymob stores "<txId>:<orderId>" — the numeric head is the part its dashboard
 * shows, so that is what comes back.
 */
export function displayGatewayReference(ref: string | null | undefined): string | null {
  const value = (ref ?? '').trim();
  if (!value || isInternalReference(value)) return null;
  const head = value.split(':')[0].trim();
  if (/^[0-9]{5,}$/.test(head)) return head;
  return value;
}
