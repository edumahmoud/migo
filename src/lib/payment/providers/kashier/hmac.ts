/**
 * Kashier webhook signatures.
 *
 * Per developers.kashier.io/docs/webhooks (Step 4):
 *   1. sort data.signatureKeys alphabetically (they are keys of `data`)
 *   2. build "k1=urlencoded(v1)&k2=urlencoded(v2)…" — only the values are
 *      URL-encoded, the keys and the separators are not
 *   3. HMAC-SHA256 hex of that payload with the Payment API Key
 *   4. compare with the x-kashier-signature request header
 */

import { createHmac, timingSafeEqual } from 'crypto';

export function buildKashierSignaturePayload(
  data: Record<string, unknown>,
  signatureKeys: string[],
): string {
  return [...signatureKeys]
    .sort()
    .filter((key) => key in data)
    .map((key) => {
      const raw = data[key];
      const value = raw === null || raw === undefined ? '' : String(raw);
      return `${key}=${encodeURIComponent(value)}`;
    })
    .join('&');
}

export function computeKashierSignature(
  data: Record<string, unknown>,
  signatureKeys: string[],
  paymentApiKey: string,
): string {
  const payload = buildKashierSignaturePayload(data, signatureKeys);
  return createHmac('sha256', paymentApiKey).update(payload).digest('hex');
}

export function verifyKashierSignature(
  data: Record<string, unknown>,
  signatureKeys: string[],
  paymentApiKey: string,
  header: string | undefined | null,
): boolean {
  if (!header || !paymentApiKey || !Array.isArray(signatureKeys) || signatureKeys.length === 0) return false;
  const expected = computeKashierSignature(data, signatureKeys, paymentApiKey);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(header.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * The redirect back from the hosted page, signed the way Kashier documents it
 * (developers.kashier.io/docs/direct-api/hashing → "Signature"):
 *
 *   - a FIXED, ordered list of ten parameters, not the query string
 *   - joined as `k=v` with `&`, values left un-encoded
 *   - the literal string `null` for a parameter absent from the redirect
 *   - HMAC-SHA256 hex with the Payment API Key (not the Secret Key)
 *
 * The fixed key set and its order are what make a tampered value fail: all ten
 * are inside the payload, so changing any one of them breaks the signature.
 * Anything the gateway did not sign — our own labels, `mode` — proves nothing.
 */
export const KASHIER_REDIRECT_FIELDS = [
  'paymentStatus',
  'cardDataToken',
  'maskedCard',
  'merchantOrderId',
  'orderId',
  'cardBrand',
  'orderReference',
  'transactionId',
  'amount',
  'currency',
] as const;

export function buildKashierRedirectPayload(params: Record<string, string | undefined>): string {
  return KASHIER_REDIRECT_FIELDS.map((key) => {
    const value = params[key];
    return `${key}=${value === undefined || value === null ? 'null' : String(value)}`;
  }).join('&');
}

export function verifyKashierRedirectSignature(
  params: Record<string, string | undefined>,
  paymentApiKey: string,
  signature: string | undefined | null,
): boolean {
  if (!signature || !paymentApiKey) return false;
  const expected = Buffer.from(
    createHmac('sha256', paymentApiKey).update(buildKashierRedirectPayload(params)).digest('hex'),
    'utf8',
  );
  const given = Buffer.from(signature.trim().toLowerCase(), 'utf8');
  return expected.length === given.length && timingSafeEqual(expected, given);
}
