/**
 * A second, different gateway transaction for an order that is already paid.
 *
 * The first charge activates the subscription; a second one is money taken for
 * something the student already owns. Nothing here refunds or writes to the
 * ledger — it only decides whether an incoming transaction is a new charge and
 * produces the idempotency key for the event that records it.
 */
export function isDifferentCharge(
  incomingTxnId: string | null | undefined,
  recordedPaymentIds: Array<string | null | undefined>,
  orderId: string,
): boolean {
  const incoming = (incomingTxnId ?? '').trim();
  if (!incoming) return false;
  const recorded = recordedPaymentIds
    .map((v) => (v ?? '').trim())
    .filter(Boolean);
  if (recorded.length === 0) return false;
  // Multi-subject sessions record `${txnId}:${orderId}`; single orders record
  // the bare transaction id. Either shape means "this same charge".
  if (recorded.includes(incoming)) return false;
  if (recorded.includes(`${incoming}:${orderId}`)) return false;
  return true;
}

export function duplicateChargeEventKey(provider: string, txnId: string, orderId: string): string {
  return `dup-charge:${(provider || 'unknown').toLowerCase()}:${txnId}:${orderId}`;
}
