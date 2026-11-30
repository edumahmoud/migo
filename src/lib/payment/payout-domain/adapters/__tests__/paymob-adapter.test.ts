import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { PaymobDisbursementAdapter, __resetPaymobTokenCacheForTests } from '../paymob-disbursement-adapter';
import type { PayoutRequest } from '../../provider';

const ENV_KEYS = [
  'PAYMOB_PAYOUT_BASE_URL', 'PAYMOB_PAYOUT_CLIENT_ID', 'PAYMOB_PAYOUT_CLIENT_SECRET',
  'PAYMOB_PAYOUT_USERNAME', 'PAYMOB_PAYOUT_PASSWORD', 'PAYMOB_PAYOUT_CUSTOMER_BEARS_FEES',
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

const tokenOk = () => json(200, { access_token: 'tok', expires_in: 3600, refresh_token: 'r', token_type: 'Bearer' });

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  process.env.PAYMOB_PAYOUT_BASE_URL = 'https://stagingpayouts.paymobsolutions.com/api/secure';
  process.env.PAYMOB_PAYOUT_CLIENT_ID = 'cid';
  process.env.PAYMOB_PAYOUT_CLIENT_SECRET = 'csecret';
  process.env.PAYMOB_PAYOUT_USERNAME = 'user';
  process.env.PAYMOB_PAYOUT_PASSWORD = 'pass';
  delete process.env.PAYMOB_PAYOUT_CUSTOMER_BEARS_FEES;
  __resetPaymobTokenCacheForTests();
  calls = [];
  globalThis.fetch = (async (url: string, init: any) => {
    const c: Call = {
      url: String(url),
      method: init?.method ?? 'GET',
      body: init?.body && String(init.headers?.['Content-Type']).includes('json') ? JSON.parse(init.body) : init?.body,
      headers: init?.headers ?? {},
    };
    calls.push(c);
    const r = handler(c);
    if (r === 'throw') throw new Error('network down');
    return r;
  }) as unknown as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

/** Default Paymob: token ok, inquiry finds nothing, disburse succeeds. */
function happy(disburse: (c: Call) => Response | 'throw' = () => json(200, {
  transaction_id: 'txn-1', disbursement_status: 'success', status_code: '200', status_description: 'ok',
})): Handler {
  return (c) => {
    if (c.url.endsWith('/o/token/')) return tokenOk();
    if (c.url.endsWith('/transaction/inquire/by-reference/')) return json(200, { count: 0, results: [] });
    if (c.url.endsWith('/disburse/')) return disburse(c);
    return json(404, {});
  };
}
const disburseCalls = () => calls.filter((c) => c.url.endsWith('/disburse/'));

describe('PaymobDisbursementAdapter', () => {
  it('authenticates with OAuth password grant and disburses to a wallet', async () => {
    handler = happy();
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('completed');
    expect(r.providerReference).toBe('txn-1');

    const tok = calls.find((c) => c.url.endsWith('/o/token/'))!;
    expect(tok.method).toBe('POST');
    expect(String(tok.headers['Authorization'])).toBe('Basic ' + Buffer.from('cid:csecret').toString('base64'));
    expect(String(tok.body)).toContain('grant_type=password');

    const d = disburseCalls()[0];
    expect(d.url).toBe('https://stagingpayouts.paymobsolutions.com/api/secure/disburse/');
    expect(d.headers['Authorization']).toBe('Bearer tok');
    expect(d.body.issuer).toBe('vodafone');
    expect(d.body.msisdn).toBe('01012345678');
    expect(d.body.amount).toBe(250.5);
    expect(d.body.client_reference_id).toBe('11111111-2222-4333-8444-555555555555');
    expect(d.body.customer_bears_fees).toBeUndefined();
  });

  it('sends bank transfers as instant_bank with bank code and name', async () => {
    handler = happy(() => json(200, { transaction_id: 'txn-b', disbursement_status: 'pending', status_code: '8000' }));
    const r = await new PaymobDisbursementAdapter().executePayout(req({
      methodType: 'bank_account', amount: 500,
      recipient: { method_type: 'bank_account', bank_name: 'CIB', account_number: '1234567890123456', holder_name: 'Sara Hassan' },
    }));
    expect(r.status).toBe('accepted');
    expect(r.providerReference).toBe('txn-b');
    const d = disburseCalls()[0].body;
    expect(d.issuer).toBe('instant_bank');
    expect(d.bank_code).toBe('CIB');
    expect(d.bank_card_number).toBe('1234567890123456');
    expect(d.full_name).toBe('Sara Hassan');
  });

  it('never sends when Paymob already has this reference (no double send)', async () => {
    handler = (c) => {
      if (c.url.endsWith('/o/token/')) return tokenOk();
      if (c.url.endsWith('/transaction/inquire/by-reference/'))
        return json(200, { count: 1, results: [{ transaction_id: 'txn-old', disbursement_status: 'successful' }] });
      return json(500, {});
    };
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('completed');
    expect(r.providerReference).toBe('txn-old');
    expect(disburseCalls().length).toBe(0);
  });

  it('does not send when the duplicate check itself fails', async () => {
    handler = (c) => {
      if (c.url.endsWith('/o/token/')) return tokenOk();
      return json(503, {});
    };
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('failed');
    expect(r.failureCode).toBe('PRECHECK_UNAVAILABLE');
    expect(disburseCalls().length).toBe(0);
  });

  it('treats a timeout on disburse as ambiguous (processing), never failed', async () => {
    handler = happy(() => 'throw');
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('accepted');
    expect(r.providerReference).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('treats HTTP 500/429 on disburse as ambiguous', async () => {
    handler = happy(() => json(500, {}));
    expect((await new PaymobDisbursementAdapter().executePayout(req())).status).toBe('accepted');
    handler = happy(() => json(429, {}));
    expect((await new PaymobDisbursementAdapter().executePayout(req())).status).toBe('accepted');
  });

  it('reports a definite 4xx rejection as failed with Paymob\'s reason', async () => {
    handler = happy(() => json(400, { status_code: '6007', status_description: 'insufficient budget' }));
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('failed');
    expect(r.failureMessage).toContain('insufficient budget');
  });

  it('maps a failed disbursement_status body to failed', async () => {
    handler = happy(() => json(200, { transaction_id: 'x', disbursement_status: 'failed', status_code: '90040', status_description: 'not subscribed' }));
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('failed');
  });

  it('rejects bad recipients and low bank amounts before any network call', async () => {
    handler = happy();
    const a = new PaymobDisbursementAdapter();
    const bad = await a.executePayout(req({ recipient: { method_type: 'wallet', wallet_number: '999', holder_name: 'Ahmed Mohamed' } }));
    expect(bad.failureCode).toBe('RECIPIENT_INVALID');
    const low = await a.executePayout(req({
      methodType: 'bank_account', amount: 50,
      recipient: { method_type: 'bank_account', bank_name: 'CIB', account_number: '1234567890', holder_name: 'Sara Hassan' },
    }));
    expect(low.failureCode).toBe('AMOUNT_INVALID');
    expect(calls.length).toBe(0);
  });

  it('refuses to run when not configured or base URL is not a Paymob host', async () => {
    handler = happy();
    process.env.PAYMOB_PAYOUT_BASE_URL = 'https://evil.example.com/api/secure';
    await expect(new PaymobDisbursementAdapter().executePayout(req())).rejects.toThrow();
    expect(calls.length).toBe(0);
  });

  it('can ask the platform fee to be borne by the recipient only via env', async () => {
    process.env.PAYMOB_PAYOUT_CUSTOMER_BEARS_FEES = 'true';
    handler = happy();
    await new PaymobDisbursementAdapter().executePayout(req());
    expect(disburseCalls()[0].body.customer_bears_fees).toBe(true);
  });

  it('refreshes the token once on 401', async () => {
    let first = true;
    handler = (c) => {
      if (c.url.endsWith('/o/token/')) return tokenOk();
      if (c.url.endsWith('/transaction/inquire/by-reference/')) {
        if (first) { first = false; return json(401, {}); }
        return json(200, { results: [] });
      }
      return json(200, { transaction_id: 't', disbursement_status: 'success' });
    };
    const r = await new PaymobDisbursementAdapter().executePayout(req());
    expect(r.status).toBe('completed');
    expect(calls.filter((c) => c.url.endsWith('/o/token/')).length).toBe(2);
  });

  it('queryPayoutStatus: completed / pending / unknown / lookup error', async () => {
    const a = new PaymobDisbursementAdapter();
    handler = (c) => c.url.endsWith('/o/token/') ? tokenOk()
      : json(200, { results: [{ transaction_id: 'tx', disbursement_status: 'successful' }] });
    expect((await a.queryPayoutStatus('ref')).status).toBe('completed');

    handler = (c) => c.url.endsWith('/o/token/') ? tokenOk()
      : json(200, { results: [{ transaction_id: 'tx', disbursement_status: 'pending' }] });
    expect((await a.queryPayoutStatus('ref')).status).toBe('accepted');

    handler = (c) => c.url.endsWith('/o/token/') ? tokenOk() : json(200, { results: [] });
    const nf = await a.queryPayoutStatus('ref');
    expect(nf.status).toBe('failed');
    expect(nf.failureCode).toBe('NOT_FOUND');

    handler = (c) => c.url.endsWith('/o/token/') ? tokenOk() : json(502, {});
    expect((await a.queryPayoutStatus('ref')).status).toBe('accepted');
  });
});
