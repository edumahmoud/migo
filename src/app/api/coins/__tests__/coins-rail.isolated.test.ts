import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';
import { createHmac } from 'crypto';

/**
 * The Coins rail against a stubbed Supabase client: no database, no gateway, no money.
 * What it proves is the shape of the rail — exact-once credit, amount and currency checks,
 * signature checks, insufficient balance refusal — and that a coin flow never touches a course
 * table or the subscription activation RPC.
 */

const touchedTables = new Set<string>();
const calledRpcs: string[] = [];

const state = {
  packageRow: { id: 'pkg-1', name: 'تجربة', coins: 1000, price_egp: 100, currency: 'EGP', is_active: true, audience: 'both' } as Record<string, unknown> | null,
  orderRow: null as Record<string, unknown> | null,
  creditResult: { ok: true, credited: true, balance: 1000 } as Record<string, unknown>,
  spendResult: { ok: true, charged: true, balance: 990 } as Record<string, unknown>,
  balance: 0,
};

function builder(table: string) {
  touchedTables.add(table);
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.order = self;
  chain.limit = self;
  chain.update = self;
  chain.insert = self;
  chain.maybeSingle = async () => ({
    data: table === 'coin_packages' ? state.packageRow : table === 'coin_orders' ? state.orderRow : table === 'coin_accounts' ? { balance: state.balance } : null,
    error: null,
  });
  chain.single = async () => ({
    data: table === 'coin_orders' ? { id: 'order-1', checkout_url: '/coins/sandbox-pay?ref=x', price_egp: 100, currency: 'EGP', coins: 1000 } : null,
    error: null,
  });
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
  return chain as Record<string, unknown>;
}

const realSupabaseModule = await import('@/lib/supabase-server');

mock.module('@/lib/supabase-server', () => ({
  ...realSupabaseModule,
  supabaseServer: {
    from: (table: string) => builder(table),
    rpc: async (name: string) => {
      calledRpcs.push(name);
      if (name === 'coin_credit_from_payment') return { data: state.creditResult, error: null };
      if (name === 'coin_spend') return { data: state.spendResult, error: null };
      return { data: null, error: null };
    },
  },
}));

const { POST: checkout } = await import('@/app/api/coins/checkout/route');
const { POST: webhook } = await import('@/app/api/coins/webhook/route');
const { spend, creditFromPayment } = await import('@/lib/coins/service');

const SECRET = 'sandbox-secret-for-tests';
process.env.COINS_SANDBOX_WEBHOOK_SECRET = SECRET;

function signed(payload: Record<string, unknown>) {
  const body = JSON.stringify(payload);
  const sig = createHmac('sha256', SECRET).update(`${payload.provider_order_ref}:${payload.provider_txn_id}`).digest('hex');
  return new NextRequest('https://attendo-lms.vercel.app/api/coins/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-coins-signature': sig },
    body,
  });
}

beforeEach(() => {
  touchedTables.clear();
  calledRpcs.length = 0;
  state.orderRow = { id: 'order-1', user_id: 'user-1', coins: 1000, price_egp: 100, currency: 'EGP', status: 'pending', provider: 'sandbox' };
  state.creditResult = { ok: true, credited: true, balance: 1000 };
  state.spendResult = { ok: true, charged: true, balance: 990 };
});

describe('a coin top-up credits exactly once', () => {
  test('a signed callback credits the order', async () => {
    const res = await webhook(signed({ provider_order_ref: 'coin_1', provider_txn_id: 'txn-1', amount: 100, currency: 'EGP', status: 'paid' }));
    const json = (await res.json()) as { success: boolean; credited?: boolean; balance?: number };
    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.credited).toBe(true);
    expect(json.balance).toBe(1000);
    expect(calledRpcs).toContain('coin_credit_from_payment');
  });

  test('a repeated callback credits nothing the second time', async () => {
    state.creditResult = { ok: true, credited: false, balance: 1000 };
    const res = await webhook(signed({ provider_order_ref: 'coin_1', provider_txn_id: 'txn-1', amount: 100, currency: 'EGP', status: 'paid' }));
    const json = (await res.json()) as { credited?: boolean };
    expect(json.credited).toBe(false);
  });

  test('a wrong amount is refused before any credit', async () => {
    const res = await webhook(signed({ provider_order_ref: 'coin_1', provider_txn_id: 'txn-2', amount: 5, currency: 'EGP', status: 'paid' }));
    expect(res.status).toBe(409);
    expect(calledRpcs).not.toContain('coin_credit_from_payment');
  });

  test('a wrong currency is refused', async () => {
    const res = await webhook(signed({ provider_order_ref: 'coin_1', provider_txn_id: 'txn-3', amount: 100, currency: 'USD', status: 'paid' }));
    expect(res.status).toBe(409);
  });

  test('an unsigned callback is rejected', async () => {
    const req = new NextRequest('https://attendo-lms.vercel.app/api/coins/webhook', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-coins-signature': 'deadbeef' },
      body: JSON.stringify({ provider_order_ref: 'coin_1', provider_txn_id: 'txn-4', amount: 100, currency: 'EGP', status: 'paid' }),
    });
    const res = await webhook(req);
    expect(res.status).toBe(401);
    expect(calledRpcs).toHaveLength(0);
  });

  test('a callback for an unknown order is not payable', async () => {
    state.orderRow = null;
    const res = await webhook(signed({ provider_order_ref: 'nope', provider_txn_id: 'txn-5', amount: 100, currency: 'EGP', status: 'paid' }));
    expect(res.status).toBe(404);
  });
});

describe('spending coins', () => {
  test('a short balance is reported, not thrown', async () => {
    state.spendResult = { ok: false, error: 'insufficient_balance', balance: 3 };
    const result = await spend({ userId: 'user-1', action: 'summary', ref: 'sum-1', chars: 5000 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe('insufficient_balance');
  });

  test('the charge is priced server-side from the content, not from the caller', async () => {
    await spend({ userId: 'user-1', action: 'summary', ref: 'sum-2', chars: 5000 });
    const result = await spend({ userId: 'user-1', action: 'summary', ref: 'sum-2', chars: 5000 });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.coins).toBe(20);
  });
});

describe('isolation from course money', () => {
  test('a full coin flow touches coin tables only, and never the activation RPC', async () => {
    await checkout(new NextRequest('https://attendo-lms.vercel.app/api/coins/checkout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ packageId: 'pkg-1' }),
    }));
    await webhook(signed({ provider_order_ref: 'coin_1', provider_txn_id: 'txn-9', amount: 100, currency: 'EGP', status: 'paid' }));
    await creditFromPayment({ coinOrderId: 'order-1', providerTxnId: 'txn-9' });

    for (const table of touchedTables) {
      expect(['coin_packages', 'coin_orders', 'coin_accounts', 'coin_ledger']).toContain(table);
    }
    expect(calledRpcs).not.toContain('activate_subscription_after_payment');
    for (const rpc of calledRpcs) {
      expect(rpc.startsWith('coin_')).toBe(true);
    }
  });
});
