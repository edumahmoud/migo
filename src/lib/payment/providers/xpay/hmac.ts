/**
 * XPay webhook signatures.
 *
 * Per docs.xpay.app/en/integrate/webhooks/verifying-signatures:
 *   header: XPay-Signature: t=<unix seconds>,v1=<hex hmac>
 *   signedPayload = `${t}.${rawBody}`
 *   signature     = HMAC-SHA256(endpointSecret, signedPayload), hex
 * and a request older than five minutes is rejected (replay window).
 */

import { createHmac, timingSafeEqual } from 'crypto';

const TOLERANCE_SECONDS = 300;

export interface XPaySignatureCheck {
  valid: boolean;
  reason?: 'missing_header' | 'malformed' | 'stale' | 'mismatch';
}

function parseHeader(header: string): { t?: string; v1?: string } {
  const out: { t?: string; v1?: string } = {};
  for (const part of header.split(',')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key === 't') out.t = value;
    if (key === 'v1') out.v1 = value;
  }
  return out;
}

export function verifyXPaySignature(
  rawBody: string,
  header: string | undefined | null,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): XPaySignatureCheck {
  if (!header) return { valid: false, reason: 'missing_header' };
  const { t, v1 } = parseHeader(header);
  const timestamp = Number.parseInt(t ?? '', 10);
  if (!Number.isFinite(timestamp) || !v1) return { valid: false, reason: 'malformed' };
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) return { valid: false, reason: 'stale' };

  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(v1, 'utf8');
  if (a.length !== b.length) return { valid: false, reason: 'mismatch' };
  return timingSafeEqual(a, b) ? { valid: true } : { valid: false, reason: 'mismatch' };
}
