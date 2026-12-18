import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';
import * as __realProvider from '@/lib/coins/provider';

/**
 * POST /api/coins/verify with the provider and the wallet stubbed.
 *
 * What it pins down: nothing the browser says is trusted — the provider is asked directly, the
 * amount and currency must match the order snapshot, another account's order does not exist for
 * this caller, and a repeat call on a credited order never credits twice.
 */

const state = {
  order: {
    id: 'order-1',
    user_id: 'user-1',
    status: 'pending',
    provider: 'kashier',
    provider_order_ref: 'coin_ref',
    provider_payment_ref: null as string | null,
    gateway_id: 'gw-1',
    price_egp: 10,
    currency: 'EGP',
  } as Record<string, unknown> | null,
  verify: { status: 'paid', transactionId: 'txn-1', amount: 10, currency: 'EGP' } as Record<string, unknown> | null,
  credits: [] as Record<string, unknown>[],
  verifyCalls: 0,
};

const realSupabaseModule = await import('@/lib/supabase-server');
mock.module('@/lib/supabase-server', () => ({
  ...realSupabaseModule,
  supabaseServer: {
    from: () => {
      const chain: Record<string, unknown> = {};
      const self = () => chain;
      chain.select = self;
      chain.eq = self;
      chain.update = self;
      chain.maybeSingle = async () => ({ data: state.order, error: null });
      chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
      return chain;
    },
  },
}));

const realAuth = await import('@/lib/auth-helpers');
mock.module('@/lib/auth-helpers', () => ({
  ...realAuth,
  authenticateRequest: async () => ({ success: true, user: { id: 'user-1', email: 'u@example.com' } }),
}));

mock.module('@/lib/coins/provider', () => ({
  ...__realProvider,
  verifyCoinPayment: async () => {
    state.verifyCalls += 1;
    return state.verify;
  },
}));

mock.module('@/lib/coins/service', () => ({
  creditFromPayment: async (input: Record<string, unknown>) => {
    state.credits.push(input);
    return { credited: true, balance: 100 };
  },
  getBalance: async () => 100,
}));

const { POST } = await import('@/app/api/coins/verify/route');

function request(body: Record<string, unknown>): NextRequest {
  return new NextRequest('https://app.example/api/coins/verify', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
}

beforeEach(() => {
  state.order = {
    id: 'order-1',
    user_id: 'user-1',
    status: 'pending',
    provider: 'kashier',
    provider_order_ref: 'coin_ref',
    provider_payment_ref: null,
    gateway_id: 'gw-1',
    price_egp: 10,
    currency: 'EGP',
  };
  state.verify = { status: 'paid', transactionId: 'txn-1', amount: 10, currency: 'EGP' };
  state.credits = [];
  state.verifyCalls = 0;
});

describe('POST /api/coins/verify', () => {
  test('a paid session credits the order once, with the provider transaction id', async () => {
    const res = await POST(request({ orderId: 'order-1' }));
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.success).toBe(true);
    expect(json.credited).toBe(true);
    expect(state.credits.length).toBe(1);
    expect(state.credits[0].providerTxnId).toBe('txn-1');
    expect(state.credits[0].coinOrderId).toBe('order-1');
  });

  test('a session the provider has not marked paid credits nothing', async () => {
    state.verify = { status: 'pending' };
    const res = await POST(request({ orderId: 'order-1' }));
    expect(res.status).toBe(200);
    const json = await res.json() as Record<string, unknown>;
    expect(json.success).toBe(false);
    expect(json.status).toBe('pending');
    expect(state.credits.length).toBe(0);
  });

  test('a provider amount that does not match the snapshot is refused before any credit', async () => {
    state.verify = { status: 'paid', transactionId: 'txn-1', amount: 1, currency: 'EGP' };
    const res = await POST(request({ orderId: 'order-1' }));
    expect(res.status).toBe(409);
    expect(state.credits.length).toBe(0);
  });

  test('a different currency is refused too', async () => {
    state.verify = { status: 'paid', transactionId: 'txn-1', amount: 10, currency: 'USD' };
    const res = await POST(request({ orderId: 'order-1' }));
    expect(res.status).toBe(409);
    expect(state.credits.length).toBe(0);
  });

  test("another account's order does not exist for this caller", async () => {
    state.order = { ...state.order, user_id: 'user-2' };
    const res = await POST(request({ orderId: 'order-1' }));
    expect(res.status).toBe(404);
    expect(state.credits.length).toBe(0);
    expect(state.verifyCalls).toBe(0);
  });

  test('an already credited order is answered without asking the provider again', async () => {
    state.order = { ...state.order, status: 'credited' };
    const res = await POST(request({ orderId: 'order-1' }));
    const json = await res.json() as Record<string, unknown>;
    expect(json.success).toBe(true);
    expect(json.credited).toBe(false);
    expect(state.verifyCalls).toBe(0);
    expect(state.credits.length).toBe(0);
  });

  test('a missing order id is refused', async () => {
    const res = await POST(request({}));
    expect(res.status).toBe(400);
    expect(state.verifyCalls).toBe(0);
  });
});
