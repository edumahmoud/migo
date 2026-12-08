// =====================================================
// Kashier verifyPayment — reads the session back from the gateway
// =====================================================
// GET /v3/payment/sessions/{sessionId}/payment with the secret key. This is
// what settles an order whose webhook never arrived, so the mapping from
// Kashier's status to ours is the thing worth pinning down.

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
    mockGateway({ status: 'SUCCESS', amount: 300, currency: 'EGP', transactionId: 'TX-1' });
    await verify(new KashierAdapter());
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://test-api.kashier.io/v3/payment/sessions/sess_123/payment');
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe('sk_test_only');
    expect(calls[0].init?.method).toBe('GET');
  });

  it('maps a paid session to paid, with the amount in major units', async () => {
    mockGateway({ status: 'SUCCESS', amount: 350, currency: 'EGP', transactionId: 'TX-249893963' });
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(true);
    expect(result.status).toBe('paid');
    expect(result.amount).toBe(350);
    expect(result.currency).toBe('EGP');
    expect(result.providerTransactionId).toBe('TX-249893963');
  });

  it('maps a failed session to failed and never to paid', async () => {
    mockGateway({ status: 'FAILURE', amount: 350, currency: 'EGP' });
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('failed');
  });

  it('keeps a pending session pending', async () => {
    mockGateway({ status: 'PENDING' });
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('pending');
  });

  it('stays pending when the gateway cannot be read', async () => {
    mockGateway({ message: 'internal error' }, 500);
    const result = await verify(new KashierAdapter());
    expect(result.success).toBe(false);
    expect(result.status).toBe('pending');
    expect(String(result.metadata?.message ?? '')).toContain('webhook');
  });

  it('does not call the gateway without a session or a secret key', async () => {
    mockGateway({ status: 'SUCCESS' });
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
