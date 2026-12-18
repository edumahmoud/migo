import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as __realProvider from '@/lib/coins/provider';

/**
 * A verified webhook must credit even when the provider's read-back lags.
 *
 * This is the regression for the 2026-12-16 incident: Kashier's callback verified paid
 * (TX-5565791891) while its session read-back answered "pending" for minutes, the rail trusted the
 * read-back, and a buyer was left paid and empty-handed. The order below is stubbed, so no
 * database and no gateway are touched.
 */

const state = {
  order: null as Record<string, unknown> | null,
  creditCalls: [] as Array<{ coinOrderId: string; providerTxnId?: string; allowCancelled?: boolean }>,
  creditResult: { credited: true, balance: 1018 },
  stamped: null as Record<string, unknown> | null,
  readBackCalls: 0,
  readBackAnswer: null as Record<string, unknown> | null,
};

function builder(table: string) {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = self;
  chain.in = self;
  chain.is = self;
  chain.order = self;
  chain.limit = self;
  chain.update = (values: Record<string, unknown>) => {
    if (table === 'coin_orders') state.stamped = values;
    return chain;
  };
  chain.maybeSingle = async () => ({ data: table === 'coin_orders' ? state.order : null, error: null });
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
  return chain as Record<string, unknown>;
}

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: { from: (table: string) => builder(table) },
}));

mock.module('@/lib/coins/service', () => ({
  creditFromPayment: async (input: { coinOrderId: string; providerTxnId?: string }) => {
    state.creditCalls.push(input);
    return state.creditResult;
  },
  getBalance: async () => 1018,
}));

mock.module('@/lib/coins/provider', () => ({
  ...__realProvider,
  verifyCoinPayment: async () => {
    state.readBackCalls += 1;
    return state.readBackAnswer;
  },
  verifyCoinOrderByReference: async () => null,
}));

const { creditCoinOrderFromVerifiedWebhook } = await import('@/lib/coins/settle');

const order = {
  id: 'order-1',
  user_id: 'user-1',
  status: 'pending',
  provider: 'kashier',
  provider_order_ref: 'order-1',
  provider_payment_ref: 'session-1',
  gateway_id: 'gw-1',
  price_egp: 10,
  currency: 'EGP',
};

beforeEach(() => {
  state.order = { ...order };
  state.creditCalls = [];
  state.creditResult = { credited: true, balance: 1018 };
  state.stamped = null;
  state.readBackCalls = 0;
  state.readBackAnswer = null;
});

describe('creditCoinOrderFromVerifiedWebhook', () => {
  test('credits from a verified callback even when the read-back says pending', async () => {
    state.readBackAnswer = { status: 'pending' };

    const result = await creditCoinOrderFromVerifiedWebhook({
      orderId: 'order-1',
      status: 'paid',
      transactionId: 'TX-5565791891',
      amount: 10,
      currency: 'EGP',
    });

    expect(result).toEqual({ outcome: 'credited', credited: true, balance: 1018 });
    // allowCancelled stays false for a live order: only a cancelled one is settled that way.
    expect(state.creditCalls).toEqual([{ coinOrderId: 'order-1', providerTxnId: 'TX-5565791891', allowCancelled: false }]);
    // The read-back is the fallback, not the first authority: it must not even be asked.
    expect(state.readBackCalls).toBe(0);
    // The provider's number is stamped on the order so the reconcile can settle the same txn.
    expect(state.stamped).toMatchObject({ provider_txn_id: 'TX-5565791891' });
  });

  test('a replayed callback credits once: the second call sees a credited order', async () => {
    const first = await creditCoinOrderFromVerifiedWebhook({
      orderId: 'order-1', status: 'paid', transactionId: 'TX-1', amount: 10, currency: 'EGP',
    });
    expect(first.outcome).toBe('credited');

    state.order = { ...order, status: 'credited' };
    const second = await creditCoinOrderFromVerifiedWebhook({
      orderId: 'order-1', status: 'paid', transactionId: 'TX-1', amount: 10, currency: 'EGP',
    });

    expect(second).toEqual({ outcome: 'credited', credited: false, balance: 1018 });
    expect(state.creditCalls).toHaveLength(1);
  });

  test('an amount that does not match the snapshot falls back to the read-back and credits nothing', async () => {
    state.readBackAnswer = { status: 'pending' };

    const result = await creditCoinOrderFromVerifiedWebhook({
      orderId: 'order-1', status: 'paid', transactionId: 'TX-2', amount: 1, currency: 'EGP',
    });

    expect(result).toEqual({ outcome: 'pending', status: 'pending' });
    expect(state.creditCalls).toHaveLength(0);
    expect(state.readBackCalls).toBeGreaterThan(0);
  });

  test('a callback without a transaction id cannot settle on its own', async () => {
    state.readBackAnswer = { status: 'pending' };

    const result = await creditCoinOrderFromVerifiedWebhook({
      orderId: 'order-1', status: 'paid', transactionId: null, amount: 10, currency: 'EGP',
    });

    expect(result.outcome).toBe('pending');
    expect(state.creditCalls).toHaveLength(0);
  });
});
