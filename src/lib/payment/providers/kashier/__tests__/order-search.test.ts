import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { KashierAdapter } from '../adapter';

const creds = { secretKey: 'sk_test_123', apiKey: 'pk_test_123', merchantId: 'MID-1' } as never;
const testConfig = { mode: 'test' } as never;

interface Call {
  url: string;
  init: RequestInit;
}

const realFetch = globalThis.fetch;
let calls: Call[] = [];
let respond: (url: string) => unknown;

function installFetch() {
  calls = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init: init ?? {} });
    return new Response(JSON.stringify(respond(url)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const ORDER_REF = '0cc342b8-f4a0-4b0f-9d9f-18ea2288b571';

function searchPayload(status: string, transactions?: unknown[]) {
  return {
    status: 'SUCCESS',
    message: 'Orders retrieved successfully',
    data: [
      {
        merchantOrderId: ORDER_REF,
        orderId: 'kashier-order-1',
        status,
        amount: '500.00',
        currency: 'EGP',
        ...(transactions ? { transactions } : {}),
      },
    ],
    pagination: { total: 1, page: 1, limit: 20, pages: 1 },
  };
}

describe('kashier reverse lookup settles an order without its webhook', () => {
  beforeEach(installFetch);
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  test('it asks Kashier for our own merchant order id on the test host', async () => {
    respond = () => searchPayload('CAPTURED', []);
    await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('https://test-api.kashier.io/v3/payment/orders');
    expect(calls[0].url).toContain(`search=${ORDER_REF}`);
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('sk_test_123');
  });

  test('CAPTURED with a successful pay transaction is a paid order', async () => {
    respond = () =>
      searchPayload('CAPTURED', [
        { operation: '3dsecure_verify', status: 'SUCCESS', transactionResponseCode: 'AUTHENTICATION_IN_PROGRESS' },
        { operation: 'pay', status: 'SUCCESS', transactionResponseCode: 'APPROVED', transactionId: 'TX-5565791818', isSettled: true },
      ]);

    const txs = await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    const paid = txs.find((t) => t.success);
    expect(paid?.id).toBe('TX-5565791818');
    expect(paid?.amountCents).toBe(50000);
    expect(paid?.currency).toBe('EGP');
    // the 3DS leg is not a payment
    expect(txs.filter((t) => t.success)).toHaveLength(1);
  });

  test('an order Kashier has not decided yet is pending, never paid', async () => {
    respond = () => searchPayload('INITIATED', [{ operation: 'pay', status: 'PENDING' }]);

    const txs = await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    expect(txs.every((t) => !t.success)).toBe(true);
    expect(txs.every((t) => t.pending === true)).toBe(true);
  });

  test('a declined attempt on a failed order is not paid and not pending', async () => {
    respond = () =>
      searchPayload('FAILED', [
        { operation: 'pay', status: 'FAILURE', transactionResponseCode: 'DECLINED', transactionId: 'TX-bad' },
      ]);

    const txs = await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    expect(txs).toHaveLength(1);
    expect(txs[0].success).toBe(false);
    expect(txs[0].pending).toBe(false);
  });

  test('an order with no transaction list still reports its own status', async () => {
    respond = () => searchPayload('CAPTURED');

    const txs = await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    expect(txs).toHaveLength(1);
    expect(txs[0].success).toBe(true);
    expect(txs[0].id).toBe('kashier-order-1');
  });

  test('another order in the same response is not mistaken for ours', async () => {
    respond = () => ({
      status: 'SUCCESS',
      data: [
        { merchantOrderId: 'someone-else', orderId: 'k-2', status: 'CAPTURED', amount: '999.00', currency: 'EGP', transactions: [] },
        { merchantOrderId: ORDER_REF, orderId: 'k-1', status: 'INITIATED', amount: '500.00', currency: 'EGP', transactions: [{ operation: 'pay', status: 'PENDING' }] },
      ],
    });

    const txs = await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    expect(txs.every((t) => !t.success)).toBe(true);
    expect(txs[0].amountCents).toBe(50000);
  });

  test('no secret key means no call at all', async () => {
    respond = () => searchPayload('CAPTURED');
    const txs = await new KashierAdapter().listTransactions(ORDER_REF, { secretKey: '', apiKey: 'x', merchantId: 'm' } as never, testConfig);
    expect(txs).toEqual([]);
    expect(calls).toHaveLength(0);
  });
  test('no matching order is an empty result, never the newest order on the account', async () => {
    // This used to fall back to orders[0]: a search for one merchant order id
    // could return somebody else's order and its money.
    respond = () => ({
      status: 'SUCCESS',
      data: [
        { merchantOrderId: 'someone-else', orderId: 'k-2', status: 'CAPTURED', amount: '999.00', currency: 'EGP', transactions: [] },
      ],
    });

    const txs = await new KashierAdapter().listTransactions(ORDER_REF, creds, testConfig);

    expect(txs).toEqual([]);
  });
});
