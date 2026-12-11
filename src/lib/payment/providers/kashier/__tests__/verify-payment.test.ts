// =====================================================
// Kashier verifyPayment — reads the session back from the gateway
// =====================================================
// GET /v3/payment/sessions/{sessionId}/payment with the secret key. This is
// what settles an order whose webhook never arrived, so both the shape of the
// answer and the mapping from Kashier's status to ours are worth pinning down.
//
// The documented answer is an envelope:
//   { "message": "success",
//     "data": { "sessionId", "status", "merchantOrderId", "amount",
//               "currency", "method", "orderId", … } }
// Every mock below uses that shape, taken from developers.kashier.io's own
// example, because reading the status off the top level is the bug this file
// exists to catch.

import { afterEach, describe, expect, it } from 'bun:test';
import { KashierAdapter } from '../adapter';

type VerifyInput = Parameters<KashierAdapter['verifyPayment']>[0];
type VerifyCreds = Parameters<KashierAdapter['verifyPayment']>[1];
type VerifyConfig = Parameters<KashierAdapter['verifyPayment']>[2];

const realFetch = globalThis.fetch;
let calls: { url: string; init?: RequestInit }[] = [];

function mockGateway(body: unknown, status = 200) {
  calls = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
}

/** The documented session document, with the fields a test cares about. */
function session(overrides: Record<string, unknown> = {}) {
  return {
    message: 'success',
    data: {
      sessionId: 'sess_123',
      status: 'PENDING',
      createdAt: '2025-02-13 07:46:38.018000+00:00',
      updatedAt: '2025-02-13 09:57:23.780000+00:00',
      merchantId: 'MID-XXXX-XXXX',
      merchantOrderId: 'testOrder123',
      amount: '100.00',
      currency: 'EGP',
      method: 'card',
      orderId: 'NA',
      paymentChannel: 'ONLINE',
      history: [{ status: 'OPENED', date: '2025-02-13 09:57:23.783000+00:00' }],
      ...overrides,
    },
  };
}

function verify(adapter: KashierAdapter, overrides: Partial<VerifyInput> = {}) {
  return adapter.verifyPayment(
    { paymentReference: 'sess_123', providerOrderReference: 'order-1', ...overrides } as VerifyInput,
    { secretKey: 'sk_test_only', apiKey: 'pk_test_only' } as VerifyCreds,
    { mode: 'test' } as VerifyConfig,
  );
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('Kashier verifyPayment', () => {
  it('reads the session on the test host with the secret key', async () => {
    mockGateway(session({ status: 'SUCCESS' }));
    await verify(new KashierAdapter());
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://test-api.kashier.io/v3/payment/sessions/sess_123/payment');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('sk_test_only');
    expect(calls[0].init?.method).toBe('GET');
  });

  it('reads the status inside data, not on the envelope', async () => {
    mockGateway(session({ status: 'SUCCESS' }));
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.metadata?.readbackFailed).toBeUndefined();
  });

  it('does not mistake a flat answer for a paid session', async () => {
    // What the old code assumed the gateway said. It must not read as paid.
    mockGateway({ status: 'SUCCESS', amount: 350, currency: 'EGP' });
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.metadata?.readbackFailed).toBe(true);
  });

  it('maps a paid session to paid, with the amount in major units', async () => {
    mockGateway(session({ status: 'SUCCESS', amount: '350.00', currency: 'EGP' }));
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.amount).toBe(350);
    expect(result.currency).toBe('EGP');
  });

  it('maps a failed session to failed and never to paid', async () => {
    mockGateway(session({ status: 'FAILURE', amount: '350.00' }));
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('failed');
  });

  it('keeps a pending session pending', async () => {
    mockGateway(session({ status: 'PENDING' }));
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.metadata?.readbackFailed).toBeUndefined();
  });

  it('never stores the gateway order id while it is "NA"', async () => {
    mockGateway(session({ status: 'SUCCESS', orderId: 'NA' }));
    const result = await verify(new KashierAdapter());
    expect(result.metadata?.kashierOrderId).toBeUndefined();
    // The merchant order id is still reported: it is ours, not theirs.
    expect(result.metadata?.merchantOrderId).toBe('testOrder123');
  });

  it('reports the gateway order id once Kashier has one', async () => {
    mockGateway(session({ status: 'SUCCESS', orderId: 'ORD-987654321' }));
    const result = await verify(new KashierAdapter());
    expect(result.metadata?.kashierOrderId).toBe('ORD-987654321');
  });

  it('stays pending when the gateway cannot be read', async () => {
    mockGateway({ message: 'internal error' }, 500);
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('pending');
    expect(result.metadata?.readbackFailed).toBe(true);
    expect(String(result.metadata?.message ?? '')).toContain('webhook');
  });

  it('does not call the gateway without a session or a secret key', async () => {
    mockGateway(session({ status: 'SUCCESS' }));
    const adapter = new KashierAdapter();
    const noSession = await verify(adapter, { paymentReference: '' });
    expect(noSession.status).toBe('pending');
    const noKey = await adapter.verifyPayment(
      { paymentReference: 'sess_123' } as VerifyInput,
      { secretKey: '', apiKey: 'pk_test_only' } as VerifyCreds,
      { mode: 'test' } as VerifyConfig,
    );
    expect(noKey.status).toBe('pending');
    expect(calls).toHaveLength(0);
  });
});
