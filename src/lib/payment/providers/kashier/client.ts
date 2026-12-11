/**
 * Kashier — HTTP client.
 *
 * Base hosts and headers per developers.kashier.io:
 *   test: https://test-api.kashier.io   live: https://api.kashier.io
 *   Authorization: <secret key>   (raw, no "Bearer")
 *   api-key: <Payment API Key>
 *
 * Amounts on the payment-session request are decimal strings ("100.00").
 * Webhook payloads carry minor units. Not yet exercised against a live account.
 */

import type {
  KashierCredentials,
  KashierConfiguration,
  KashierSessionResponse,
  KashierSessionPaymentResponse,
  KashierOrderSearchResponse,
} from './types';

const TIMEOUT_MS = 20_000;

export class KashierApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = 'KashierApiError';
    this.status = status;
    this.body = body;
  }
}

export function kashierBaseUrl(configuration?: KashierConfiguration): string {
  return configuration?.mode === 'test' ? 'https://test-api.kashier.io' : 'https://api.kashier.io';
}

async function kashierFetch(
  path: string,
  init: { method: string; body?: unknown },
  credentials: KashierCredentials,
  configuration?: KashierConfiguration,
): Promise<unknown> {
  const res = await fetch(`${kashierBaseUrl(configuration)}${path}`, {
    method: init.method,
    headers: {
      Authorization: credentials.secretKey,
      'api-key': credentials.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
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
    throw new KashierApiError(res.status, parsed, describeKashierError(parsed, res.status));
  }
  return parsed;
}

/**
 * A human-readable line for a failed Kashier call.
 *
 * Kashier returns `messages` as an object in some error shapes. The old code
 * ran `String()` over whatever it found, which is how "[object Object]" ended
 * up in the logs instead of the gateway's actual complaint.
 */
export function describeKashierError(parsed: unknown, status: number): string {
  const fallback = `Kashier request failed (${status})`;
  if (parsed == null) return fallback;
  if (typeof parsed === 'string') return parsed.trim() || fallback;
  if (typeof parsed !== 'object') return fallback;

  const record = parsed as { message?: unknown; messages?: unknown; error?: unknown; errors?: unknown };
  for (const candidate of [record.message, record.messages, record.error, record.errors]) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    if (candidate && typeof candidate === 'object') {
      try {
        const json = JSON.stringify(candidate);
        if (json && json !== '{}') return json;
      } catch {
        // unstringifiable — try the next field
      }
    }
  }
  return fallback;
}

/** POST /v3/payment/sessions — creates a hosted checkout session. */
export async function createPaymentSession(
  body: Record<string, unknown>,
  credentials: KashierCredentials,
  configuration?: KashierConfiguration,
): Promise<KashierSessionResponse> {
  return (await kashierFetch('/v3/payment/sessions', { method: 'POST', body }, credentials, configuration)) as KashierSessionResponse;
}

/** PUT /v3/payment/refund/{orderId} — documented, kept for when refunds are switched on. */
export async function refundOrder(
  orderId: string,
  body: { apiOperation: 'REFUND'; reason?: string; transaction?: { amount: number } },
  credentials: KashierCredentials,
  configuration?: KashierConfiguration,
): Promise<unknown> {
  return kashierFetch(`/v3/payment/refund/${encodeURIComponent(orderId)}`, { method: 'PUT', body }, credentials, configuration);
}

/**
 * GET /v3/payment/sessions/{sessionId}/payment — the session's payment state.
 *
 * Kashier documents this as "Step 3: Verify the result", and it is the only way
 * to settle an order whose webhook never arrived (or arrived after the student
 * closed the tab). Authorization is the secret key, same as every other call.
 */
export async function getPaymentSessionPayment(
  sessionId: string,
  credentials: KashierCredentials,
  configuration?: KashierConfiguration,
): Promise<KashierSessionPaymentResponse> {
  return (await kashierFetch(
    `/v3/payment/sessions/${encodeURIComponent(sessionId)}/payment`,
    { method: 'GET' },
    credentials,
    configuration,
  )) as KashierSessionPaymentResponse;
}

/**
 * GET /v3/payment/orders?search=<merchantOrderId> — look an order up by the
 * reference WE sent as `order`, and get back every transaction attempted
 * against it.
 *
 * This is the settle-it-anyway call: the periodic reconcile uses it when a
 * webhook never arrived, and it needs no session id because the merchant order
 * id is already stored on our order (`provider_order_ref`). `search` is a
 * partial, case-insensitive match, and the call is rejected without it.
 */
export async function searchOrdersByMerchantOrder(
  merchantOrderId: string,
  credentials: KashierCredentials,
  configuration?: KashierConfiguration,
): Promise<KashierOrderSearchResponse> {
  const search = merchantOrderId.trim().slice(0, 100);
  const query = new URLSearchParams({ search, limit: '20' });
  return (await kashierFetch(
    `/v3/payment/orders?${query.toString()}`,
    { method: 'GET' },
    credentials,
    configuration,
  )) as KashierOrderSearchResponse;
}
