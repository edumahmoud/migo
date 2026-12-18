import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as __realProvider from '@/lib/coins/provider';

/**
 * settleCoinOrder — the one rule set every coin confirmation goes through.
 *
 * What it pins down: a gateway that answers "pending" for a moment does not leave the buyer paid
 * and empty-handed (the read-back is retried), the provider's amount and currency must match the
 * order snapshot before any credit, and a credited order never credits twice.
 */

const state = {
  answers: [] as Array<Record<string, unknown> | null>,
  calls: 0,
  credits: [] as Array<Record<string, unknown>>,
};

mock.module('@/lib/coins/provider', () => ({
  ...__realProvider,
  verifyCoinPayment: async () => {
    state.calls += 1;
    return state.answers.length > 0 ? state.answers.shift() ?? null : null;
  },
  // The fallback read-back the pending path uses: a provider that never answers
  // leaves the order pending, and this stub keeps that path off the network.
  verifyCoinOrderByReference: async () => null,
}));

mock.module('@/lib/coins/service', () => ({
  creditFromPayment: async (input: Record<string, unknown>) => {
    state.credits.push(input);
    return { credited: true, balance: 1000 };
  },
  getBalance: async () => 1000,
}));

const { settleCoinOrder } = await import('@/lib/coins/settle');

const order = {
  id: 'order-1',
  user_id: 'user-1',
  status: 'pending',
  provider: 'kashier',
  provider_order_ref: 'order-1',
  provider_payment_ref: 'session-1',
  gateway_id: 'gw-1',
  price_egp: 100,
  currency: 'EGP',
};

beforeEach(() => {
  state.answers = [];
  state.calls = 0;
  state.credits = [];
});

describe('settleCoinOrder', () => {
  test('a paid session credits once with the provider transaction id', async () => {
    state.answers = [{ status: 'paid', transactionId: 'txn-1', amount: 100, currency: 'EGP' }];
    const result = await settleCoinOrder(order);
    expect(result.outcome).toBe('credited');
    expect(state.credits.length).toBe(1);
    expect(state.credits[0].providerTxnId).toBe('txn-1');
  });

  test('a pending answer is retried before giving up', async () => {
    state.answers = [
      { status: 'pending' },
      { status: 'paid', transactionId: 'txn-2', amount: 100, currency: 'EGP' },
    ];
    const result = await settleCoinOrder(order);
    expect(result.outcome).toBe('credited');
    expect(state.calls).toBe(2);
    expect(state.credits.length).toBe(1);
  });

  test('still pending after every attempt: nothing is credited', async () => {
    state.answers = [{ status: 'pending' }, { status: 'pending' }, { status: 'pending' }];
    const result = await settleCoinOrder(order);
    expect(result.outcome).toBe('pending');
    expect(state.credits.length).toBe(0);
  });

  test('a provider amount that does not match the snapshot never credits', async () => {
    state.answers = [{ status: 'paid', transactionId: 'txn-3', amount: 1, currency: 'EGP' }];
    const result = await settleCoinOrder(order);
    expect(result.outcome).toBe('mismatch');
    expect(state.credits.length).toBe(0);
  });

  test('an already credited order is answered without touching the provider', async () => {
    const result = await settleCoinOrder({ ...order, status: 'credited' });
    expect(result).toEqual({ outcome: 'credited', credited: false, balance: 1000 });
    expect(state.calls).toBe(0);
  });

  test('a sandbox or manual order is never settled from a provider', async () => {
    const result = await settleCoinOrder({ ...order, provider: 'sandbox' });
    expect(result.outcome).toBe('unavailable');
    expect(state.calls).toBe(0);
  });
});
