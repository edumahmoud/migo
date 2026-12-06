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

import type { KashierCredentials, KashierConfiguration, KashierSessionResponse } from './types';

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
    const message = typeof parsed === 'object' && parsed !== null
      ? String((parsed as { message?: unknown; messages?: unknown }).message
        ?? (parsed as { messages?: unknown }).messages
        ?? `Kashier request failed (${res.status})`)
      : `Kashier request failed (${res.status})`;
    throw new KashierApiError(res.status, parsed, message);
  }
  return parsed;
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
