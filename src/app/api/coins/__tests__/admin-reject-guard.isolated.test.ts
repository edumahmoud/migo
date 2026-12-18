import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

/**
 * Rejecting a coin top-up cannot strand money.
 *
 * `cancelled` is not reversible: no automatic path settles it and the credit function refuses it.
 * So the admin queue must not be able to cancel a top-up that carries payment evidence — the
 * gateway's transaction id, a paid timestamp, or a gateway that answers "paid" right now. This is
 * the guard that order 8a831f78 (Kashier TX-5565791887, 2026-12-15) did not have: it was paid,
 * rejected, and could never be delivered.
 */

const state = {
  order: null as Record<string, unknown> | null,
  lookup: { kind: 'not_paid' } as Record<string, unknown>,
  updates: [] as Array<Record<string, unknown>>,
  credits: [] as Array<Record<string, unknown>>,
};

mock.module('@/lib/auth-helpers', () => ({
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin' }),
  authErrorResponse: () => new Response(null, { status: 401 }),
}));

mock.module('@/lib/supabase-server', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.update = (values: Record<string, unknown>) => { state.updates.push(values); return chain; };
  chain.eq = self;
  chain.maybeSingle = async () => ({ data: state.order, error: null });
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
  return { supabaseServer: { from: () => chain } };
});

mock.module('@/lib/coins/provider', () => ({
  lookupCoinOrderPayment: async () => state.lookup,
}));

mock.module('@/lib/coins/service', () => ({
  creditFromPayment: async (input: Record<string, unknown>) => {
    state.credits.push(input);
    return { credited: true, balance: 1000 };
  },
}));

const { POST: confirm } = await import('@/app/api/admin/coins/orders/[id]/confirm/route');

const ctx = { params: Promise.resolve({ id: '8a831f78-0000-0000-0000-0687b48ab8e7' }) };

function rejectRequest(note = 'رفض من لوحة الإدارة') {
  return new NextRequest('http://localhost/api/admin/coins/orders/x/confirm', {
    method: 'POST',
    body: JSON.stringify({ action: 'reject', note }),
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  state.order = {
    id: '8a831f78-0000-0000-0000-0687b48ab8e7',
    status: 'pending',
    user_id: 'user-1',
    coins: 1000,
    provider: 'kashier',
    provider_txn_id: null,
    provider_order_ref: '8a831f78-0000-0000-0000-0687b48ab8e7',
    gateway_id: 'gw-1',
    paid_at: null,
  };
  state.lookup = { kind: 'not_paid' };
  state.updates = [];
  state.credits = [];
});

describe('rejecting a coin top-up', () => {
  test('is refused when the gateway transaction id is already on the order', async () => {
    state.order = { ...state.order, provider_txn_id: 'TX-5565791887' };
    const res = await confirm(rejectRequest(), ctx);
    const json = (await res.json()) as { success: boolean; code?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe('PAYMENT_EXISTS');
    expect(state.updates.length).toBe(0);
  });

  test('is refused when the order carries a paid timestamp', async () => {
    state.order = { ...state.order, paid_at: '2026-12-15T21:15:00Z' };
    const res = await confirm(rejectRequest(), ctx);
    expect(res.status).toBe(409);
    expect(state.updates.length).toBe(0);
  });

  test('is refused when the gateway says the top-up was paid, even with no stamp on our row', async () => {
    state.lookup = { kind: 'paid', transactionId: 'TX-5565791887' };
    const res = await confirm(rejectRequest(), ctx);
    const json = (await res.json()) as { code?: string; provider_txn_id?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe('PAYMENT_EXISTS');
    expect(json.provider_txn_id).toBe('TX-5565791887');
    expect(state.updates.length).toBe(0);
  });

  test('is refused when the gateway cannot be reached — "unknown" is not "unpaid"', async () => {
    state.lookup = { kind: 'unknown', reason: 'provider_error' };
    const res = await confirm(rejectRequest(), ctx);
    expect(res.status).toBe(503);
    expect(state.updates.length).toBe(0);
  });

  test('goes through when the gateway says nothing was paid', async () => {
    const res = await confirm(rejectRequest(), ctx);
    expect(res.status).toBe(200);
    expect(state.updates.length).toBe(1);
    expect(state.updates[0]).toMatchObject({ status: 'cancelled' });
  });

  test('a sandbox order with no payment evidence is cancellable without asking anyone', async () => {
    state.order = { ...state.order, provider: 'sandbox', provider_order_ref: 'sandbox-ref' };
    const res = await confirm(rejectRequest(), ctx);
    expect(res.status).toBe(200);
    expect(state.updates[0]).toMatchObject({ status: 'cancelled' });
  });

  test('a reject still needs a reason', async () => {
    const res = await confirm(rejectRequest('x'), ctx);
    expect(res.status).toBe(400);
    expect(state.updates.length).toBe(0);
  });
});

describe('confirming a coin top-up', () => {
  test('a gateway-backed order is never confirmed from a typed reference', async () => {
    state.order = { ...state.order, status: 'awaiting_confirmation' };
    const res = await confirm(
      new NextRequest('http://localhost/api/admin/coins/orders/x/confirm', {
        method: 'POST',
        body: JSON.stringify({ action: 'confirm', payment_reference: 'TX-1' }),
        headers: { 'content-type': 'application/json' },
      }),
      ctx,
    );
    const json = (await res.json()) as { code?: string };
    expect(res.status).toBe(409);
    expect(json.code).toBe('PROVIDER_VERIFICATION_REQUIRED');
    expect(state.credits.length).toBe(0);
  });
});
