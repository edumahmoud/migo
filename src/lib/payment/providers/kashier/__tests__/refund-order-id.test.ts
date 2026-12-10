import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { KashierAdapter } from '../adapter';

const creds = { secretKey: 'sk_test_123', apiKey: 'pk_test_123', merchantId: 'MID-1' } as never;
const config = { mode: 'test' } as never;

const realFetch = globalThis.fetch;
let calls: Array<{ url: string; method: string }> = [];

function installFetch(respond: (url: string) => unknown) {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET' });
    return new Response(JSON.stringify(respond(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const MERCHANT_REF = '0cc342b8-f4a0-4b0f-9d9f-18ea2288b571';

describe('kashier refunds address the gateway order, never our own reference', () => {
  beforeEach(() => installFetch(() => ({ status: 'SUCCESS', transactionId: 'TX-refund-1' })));
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  test('the order id from the webhook goes into the refund path', async () => {
    await new KashierAdapter().refundPayment(
      { paymentReference: 'TX-5565791818', amount: 100, metadata: { kashierOrderId: 'KASHIER-ORDER-9' } },
      creds,
      config,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/v3/payment/refund/KASHIER-ORDER-9');
    expect(calls[0].method).toBe('PUT');
    // the transaction id is not an order id: it must not end up in the path
    expect(calls[0].url).not.toContain('TX-5565791818');
  });

  test('without a stored gateway id it asks kashier for the order and uses its id', async () => {
    installFetch((url) =>
      url.includes('/v3/payment/orders')
        ? {
            status: 'SUCCESS',
            data: [{ merchantOrderId: MERCHANT_REF, orderId: 'KASHIER-ORDER-7', status: 'CAPTURED', amount: '500.00', currency: 'EGP', transactions: [] }],
          }
        : { status: 'SUCCESS', transactionId: 'TX-refund-2' },
    );

    await new KashierAdapter().refundPayment(
      { paymentReference: 'TX-5565791818', amount: 100, metadata: { merchantOrderRef: MERCHANT_REF } },
      creds,
      config,
    );

    const refundCall = calls.find((c) => c.url.includes('/refund/'));
    expect(refundCall?.url).toContain('/v3/payment/refund/KASHIER-ORDER-7');
    // our uuid never reaches the path
    expect(calls.every((c) => !c.url.includes(`/refund/${MERCHANT_REF}`))).toBe(true);
  });

  test('when the lookup finds nothing it refuses instead of refunding our own uuid', async () => {
    installFetch(() => ({ status: 'SUCCESS', data: [] }));

    await expect(
      new KashierAdapter().refundPayment(
        { paymentReference: 'TX-1', amount: 100, metadata: { merchantOrderRef: MERCHANT_REF } },
        creds,
        config,
      ),
    ).rejects.toBeTruthy();
    expect(calls.some((c) => c.url.includes('/refund/'))).toBe(false);
  });
});
