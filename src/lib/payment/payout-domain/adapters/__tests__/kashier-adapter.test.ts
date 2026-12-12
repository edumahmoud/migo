import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { KashierTransferAdapter, buildKashierHash, mapKashierTransferStatus, normalizeKashierFeeQuote } from '../kashier-transfer-adapter';
import type { PayoutRequest } from '../../provider';

const ENV_KEYS = [
  'KASHIER_TRANSFER_SECRET_KEY', 'KASHIER_TRANSFER_API_KEY', 'KASHIER_MERCHANT_ID',
  'KASHIER_TRANSFER_MODE', 'KASHIER_TRANSFER_API_BASE', 'KASHIER_TRANSFER_FEP_BASE',
];
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;

interface Call { url: string; method: string; body: any; headers: Record<string, string> }
let calls: Call[] = [];
type Handler = (c: Call) => Response | Promise<Response> | 'throw';
let handler: Handler;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function req(over: Partial<PayoutRequest> = {}): PayoutRequest {
  return {
    payoutId: '11111111-2222-4333-8444-555555555555',
    internalReference: 'PO-1',
    teacherId: 't1',
    amount: 250.5,
    currency: 'EGP',
    methodType: 'wallet',
    methodDisplayLabel: 'Wallet',
    methodMasked: '**** 5678',
    idempotencyKey: 'k',
    recipient: { method_type: 'wallet', wallet_number: '01012345678', holder_name: 'Ahmed Mohamed Ali' },
    ...over,
  };
}

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.KASHIER_TRANSFER_SECRET_KEY = 'ksk_test_abc';
  process.env.KASHIER_TRANSFER_API_KEY = 'transfer-key';
  process.env.KASHIER_MERCHANT_ID = 'MID-55657-918';
  process.env.KASHIER_TRANSFER_MODE = 'test';
  delete process.env.KASHIER_TRANSFER_API_BASE;
  delete process.env.KASHIER_TRANSFER_FEP_BASE;
  calls = [];
  handler = () => json(200, { status: 'PENDING', transferId: 'trf_1' });
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const call: Call = {
      url: String(url),
      method: String(init.method ?? 'GET'),
      body: init.body ? JSON.parse(String(init.body)) : null,
      headers: (init.headers ?? {}) as Record<string, string>,
    };
    calls.push(call);
    const out = await handler(call);
    if (out === 'throw') throw new Error('network');
    return out;
  }) as any;
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  globalThis.fetch = realFetch;
});

describe('kashier hash', () => {
  it('signs the documented string, with the transfer id as the sixth segment', () => {
    const a = buildKashierHash({ merchantId: 'MID-1', method: 'wallet', recipientName: 'A B', recipientNumber: '0100', amount: '10.00', apiKey: 'k' });
    const b = buildKashierHash({ merchantId: 'MID-1', method: 'wallet', recipientName: 'A B', recipientNumber: '0100', amount: '10.00', merchantTransferId: 'p1', apiKey: 'k' });
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(b).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});

describe('status mapping', () => {
  it('never treats a pending transfer as completed', () => {
    expect(mapKashierTransferStatus('PENDING')).toBe('accepted');
    expect(mapKashierTransferStatus('IN_TRANSIT')).toBe('accepted');
    expect(mapKashierTransferStatus(undefined)).toBe('accepted');
    expect(mapKashierTransferStatus('TRANSFERRED')).toBe('completed');
    expect(mapKashierTransferStatus('FAILED')).toBe('failed');
  });
});

describe('fee quote normalization', () => {
  it('reads fees, vat and total from several shapes', () => {
    expect(normalizeKashierFeeQuote({ fees: 5, vat: 0.7, total: 5.7 }, 100)).toMatchObject({ feeAmount: 5, vatAmount: 0.7, totalAmount: 5.7 });
    expect(normalizeKashierFeeQuote({ results: [{ fee: '5.00', tax: '0.70' }] }, 100)).toMatchObject({ feeAmount: 5, vatAmount: 0.7, totalAmount: 5.7 });
    expect(normalizeKashierFeeQuote([{ data: { fees: 2 } }], 100)).toMatchObject({ feeAmount: 2, vatAmount: 0 });
  });
});

describe('executePayout', () => {
  it('posts to the test write host with the secret key and the hash', async () => {
    const r = await new KashierTransferAdapter().executePayout(req());
    expect(calls.length).toBe(1);
    expect(calls[0].url).toBe('https://test-fep.kashier.io/v3/transfers/single');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].headers.Authorization).toBe('ksk_test_abc');
    expect(calls[0].headers['kashier-hash']).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[0].body).toMatchObject({ amount: 250.5, method: 'wallet', recipientNumber: '01012345678', merchantTransferId: '11111111-2222-4333-8444-555555555555' });
    expect(r.status).toBe('accepted');
    expect(r.providerReference).toBe('trf_1');
  });

  it('reports a network failure as accepted, never failed', async () => {
    handler = () => 'throw';
    const r = await new KashierTransferAdapter().executePayout(req());
    expect(r.status).toBe('accepted');
    expect(r.providerReference).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('reports a 5xx as accepted and a definite 4xx as failed', async () => {
    handler = () => json(503, {});
    expect((await new KashierTransferAdapter().executePayout(req())).status).toBe('accepted');
    handler = () => json(400, { code: 'INVALID_RECIPIENT', message: 'bad number' });
    const failed = await new KashierTransferAdapter().executePayout(req());
    expect(failed.status).toBe('failed');
    expect(failed.failureCode).toBe('INVALID_RECIPIENT');
  });

  it('refuses to call Kashier when the recipient is incomplete', async () => {
    const r = await new KashierTransferAdapter().executePayout(req({ recipient: { method_type: 'wallet' } }));
    expect(r.status).toBe('failed');
    expect(calls.length).toBe(0);
  });
});

describe('inquireFee', () => {
  it('uses the test read host and returns the normalized quote', async () => {
    handler = () => json(200, { fees: 6.88, vat: 0.96, total: 7.84 });
    const q = await new KashierTransferAdapter().inquireFee(250, 'wallet');
    expect(calls[0].url).toBe('https://test-api.kashier.io/v2/transfers/fee-inquiry');
    expect(calls[0].headers.Authorization).toBe('ksk_test_abc');
    expect(calls[0].body).toEqual({ transfers: [{ amount: '250.00', method: 'wallet' }] });
    expect(q).toMatchObject({ feeAmount: 6.88, vatAmount: 0.96, totalAmount: 7.84 });
  });
});
