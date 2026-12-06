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
