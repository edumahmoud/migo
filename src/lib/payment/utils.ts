/**
 * Payment Gateway Core — Utility Functions
 *
 * Generic helpers used by adapters. NOT provider-specific —
 * any adapter (Paymob, Fawry, future) can use these.
 */

/**
 * Append `gateway_id` as a query parameter to a URL.
 * Used by adapters to build the notification_url so the webhook
 * can resolve the exact gateway config used at payment creation
 * (gateway snapshot — even if the default gateway changes later).
 *
 * If the URL already has query params, uses `&`. Otherwise uses `?`.
 *
 * @param url       The base notification URL
 * @param gatewayId  The resolved gateway's DB ID
 * @returns         The URL with `gateway_id` appended
 */
export function appendGatewayIdToUrl(url: string, gatewayId: string): string {
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}gateway_id=${gatewayId}`;
}

/**
 * Generate a short, human-readable payment code from an order UUID.
 *
 * The code is derived from the first 8 characters of the UUID (uppercase)
 * prefixed with "SUB-". This is unique enough for practical use (1 in
 * 4 billion combinations) and easy to share verbally or via chat.
 *
 * Example: order UUID "73998ea0-36a1-4e76-bdc8-6eb8ac2ebcf2" → "SUB-73998EA0"
 *
 * The full UUID is still the primary key in the database — this code is
 * for display + search only.
 *
 * @param orderId  The order UUID
 * @returns        The short payment code (e.g., "SUB-73998EA0")
 */
export function generatePaymentCode(orderId: string): string {
  if (!orderId || orderId.length < 8) {
    return 'SUB-UNKNOWN';
  }
  // Take the first 8 chars (before the first hyphen) and uppercase
  const shortId = orderId.replace(/-/g, '').slice(0, 8).toUpperCase();
  return `SUB-${shortId}`;
}

/**
 * Extract the order UUID from a payment code.
 *
 * Given a code like "SUB-73998EA0", this returns the regex pattern
 * to match order UUIDs that start with "73998ea0" (case-insensitive).
 *
 * Used by the search endpoint to find orders by their short code.
 *
 * @param code  The payment code (e.g., "SUB-73998EA0")
 * @returns     The 8-char prefix to match against order UUIDs (lowercase),
 *              or null if the code format is invalid
 */
export function parsePaymentCode(code: string): string | null {
  if (!code) return null;
  // Strip any leading "SUB-" or "sub-" prefix + whitespace
  const cleaned = code.trim().toUpperCase().replace(/^(SUB-?)/, '');
  // Must be 8 hex chars (matching the UUID format)
  if (!/^[0-9A-F]{8}$/.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

/**
 * Generate a unique transaction code for a payout/settlement.
 *
 * Format: TX-YYYYMMDD-XXXX (e.g., "TX-20260930-A1B2")
 * - TX prefix (always)
 * - Date in YYYYMMDD format (compact, sortable)
 * - 4-char random alphanumeric suffix (uppercase)
 *
 * This is used by the settle + deliver-payment endpoints as the
 * `provider_reference` on the `teacher_payouts` record. It's
 * searchable via GET /api/transactions/search?code=TX-xxx
 *
 * @returns  A transaction code like "TX-20260930-A1B2"
 */
/** Internal settlement reference. Always differs from the user-facing TX code. */
export function generateInternalReference(): string {
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase().padEnd(6, '0');
  return `STL-${ymd}-${suffix}`;
}

/**
 * True when a reference is one of our own generated transaction codes
 * (TX-YYYYMMDD-XXXX) rather than a gateway's or a bank's reference.
 * Kept next to the generator so the two can never drift apart.
 */
export function isGeneratedTransactionCode(ref: string | null | undefined): boolean {
  return /^TX-\d{8}-[A-Z0-9]{4}$/.test((ref ?? '').trim());
}

export function generateTransactionCode(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `TX-${yyyy}${mm}${dd}-${suffix}`;
}

/**
 * Parse a transaction code to get the date prefix for DB search.
 *
 * Given "TX-20260930-A1B2", returns "TX-20260930-" which can be
 * used in an ILIKE query: `ilike('provider_reference', 'TX-20260930-%')`
 *
 * If the code doesn't match the TX- format, returns the raw code
 * (for backward-compat with older STL-/PAY- format codes).
 *
 * @param code  The transaction code (e.g., "TX-20260930-A1B2" or "STL-xxx")
 * @returns     A search pattern for ILIKE, or null if empty
 */
export function parseTransactionCode(code: string): string | null {
  if (!code) return null;
  const trimmed = code.trim();
  // Normalize: uppercase, remove spaces
  const normalized = trimmed.toUpperCase().replace(/\s+/g, '');
  // Accept any of: TX-*, STL-*, PAY-*, PO-*
  if (/^(TX-|STL-|PAY-|PO-)/.test(normalized)) {
    return normalized;
  }
  return null;
}


/**
 * Real Paymob transaction id from a stored provider_payment_id.
 *
 * The payment flows store either the bare numeric id ("587497310") or, when one
 * checkout pays several orders or comes from the webhook, "<txId>:<orderUuid>".
 * Manual and fallback ids ("manual_…", "force_…", "gateway_…", "verify_…",
 * "timefallback_…") are NOT gateway transactions. Returns null for those, so
 * a refund of such a payment is recorded manually and never sent to Paymob.
 */
export function paymobTransactionIdFromReference(ref: string | null | undefined): string | null {
  const m = /^(\d+)(?::[0-9a-fA-F-]{8,64})?$/.exec((ref ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
}

/** Our own ids in provider_payment_id — never a gateway transaction. */
const NON_GATEWAY_REF_PREFIX = /^(manual_|free_|force_|gateway_|verify_|timefallback_|order_|refund_)/i;

/**
 * The gateway's own transaction reference from a stored provider_payment_id,
 * for ANY gateway — not just Paymob.
 *
 *   Paymob  "587497310" or "587497310:<orderUuid>"  -> "587497310"
 *   Kashier "TX-1234567-…"                          -> "TX-1234567-…"
 *
 * Our placeholders (manual_…, free_…, force_…, gateway_…, verify_…,
 * timefallback_…, order_…) are not gateway transactions and return null, so
 * the ledger shows "—" instead of an internal id. A Paymob reference that is
 * not a real numeric transaction also returns null.
 */
export function gatewayTransactionRefFromReference(
  provider: string | null | undefined,
  ref: string | null | undefined,
): string | null {
  const raw = (ref ?? '').trim();
  if (!raw || NON_GATEWAY_REF_PREFIX.test(raw)) return null;
  if ((provider ?? '').trim().toLowerCase() === 'paymob') return paymobTransactionIdFromReference(raw);
  const [head] = raw.split(':');
  return head ? head : null;
}
