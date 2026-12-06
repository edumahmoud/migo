/**
 * XPay — HTTP client.
 *
 * Base URL and auth per docs.xpay.app: https://api.xpay.app with
 * "Authorization: Bearer <secret key>". Amounts are in the smallest currency
 * unit (piastres for EGP). Not yet exercised against a live account.
 */

import type { XPayCheckoutSession, XPayRefund } from './types';

export const XPAY_API_BASE = 'https://api.xpay.app';
const TIMEOUT_MS = 20_000;

export class XPayApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = 'XPayApiError';
    this.status = status;
    this.body = body;
  }
}

async function xpayFetch(
  path: string,
  init: { method: string; body?: unknown; secretKey: string },
): Promise<unknown> {
  const res = await fetch(`${XPAY_API_BASE}${path}`, {
    method: init.method,
    headers: {
      Authorization: `Bearer ${init.secretKey}`,
      'Content-Type': 'application/json',
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }

  if (!res.ok) {
    const message = typeof parsed === 'object' && parsed !== null && 'message' in parsed
      ? String((parsed as { message?: unknown }).message)
      : `XPay request failed (${res.status})`;
    throw new XPayApiError(res.status, parsed, message);
  }
  return parsed;
}

/** POST /checkout/sessions — hosted checkout. */
export async function createCheckoutSession(
  body: Record<string, unknown>,
  secretKey: string,
): Promise<XPayCheckoutSession> {
  return (await xpayFetch('/checkout/sessions', { method: 'POST', body, secretKey })) as XPayCheckoutSession;
}

/** GET /checkout/sessions/:id — the session's current state. */
export async function getCheckoutSession(id: string, secretKey: string): Promise<XPayCheckoutSession> {
  return (await xpayFetch(`/checkout/sessions/${encodeURIComponent(id)}`, { method: 'GET', secretKey })) as XPayCheckoutSession;
}

/** POST /refunds — full when amount is omitted, partial otherwise (smallest unit). */
export async function createRefund(
  body: { paymentIntentId?: string; chargeId?: string; amount?: number; reason?: string },
  secretKey: string,
): Promise<XPayRefund> {
  return (await xpayFetch('/refunds', { method: 'POST', body, secretKey })) as XPayRefund;
}
