import { beforeEach, describe, expect, mock, test } from 'bun:test';
import * as __realProvider from '@/lib/coins/provider';

/**
 * A paid top-up can never be stranded by a cancellation.
 *
 * This is the regression of 2026-12-15 (order 8a831f78, Kashier TX-5565791887): a top-up the
 * gateway had collected stayed pending, the admin queue rejected it, and `cancelled` turned out to
 * be a status no path settles and the credit function refuses — so the buyer's money was gone for
 * good. What is pinned down here:
 *   - a cancelled order is not settled by the buyer's paths (a human decision stands),
 *   - it IS settled by a provider-verified path, and only when the gateway proves the payment,
 *   - the credit carries allowCancelled so the RPC lets it through,
 *   - the fee the gateway reported is stored on the order after the credit.
 */

const state = {
  answers: [] as Array<Record<string, unknown> | null>,
  byReference: null as Record<string, unknown> | null,
  credits: [] as Array<Record<string, unknown>>,
  fees: [] as Array<Record<string, unknown>>,
};

mock.module('@/lib/coins/provider', () => ({
  ...__realProvider,
  verifyCoinPayment: async () => (state.answers.length > 0 ? state.answers.shift() ?? null : null),
  verifyCoinOrderByReference: async () => state.byReference,
}));

mock.module('@/lib/coins/service', () => ({
  creditFromPayment: async (input: Record<string, unknown>) => {
    state.credits.push(input);
    return { credited: true, balance: 1000 };
  },
  getBalance: async () => 1000,
}));

mock.module('@/lib/coins/fees', () => ({
  recordCoinOrderFeeQuietly: async (input: Record<string, unknown>) => {
    state.fees.push(input);
    return { recorded: true, fee: 5, vat: 0.7, total: 5.7 };
  },
  recordCoinOrderFee: async (input: Record<string, unknown>) => {
    state.fees.push(input);
    return { recorded: true, fee: 5, vat: 0.7, total: 5.7 };
  },
}));

const { settleCoinOrder } = await import('@/lib/coins/settle');

const cancelled = {
  id: '8a831f78-0000-0000-0000-0687b48ab8e7',
  user_id: 'user-1',
  status: 'cancelled',
  provider: 'kashier',
  provider_order_ref: '8a831f78-0000-0000-0000-0687b48ab8e7',
  provider_payment_ref: 'session-1',
  gateway_id: 'gw-1',
  price_egp: 100,
  currency: 'EGP',
};

beforeEach(() => {
  state.answers = [];
  state.byReference = null;
  state.credits = [];
  state.fees = [];
});

describe('a cancelled coin top-up', () => {
  test('is left alone by the buyer path — a human cancellation stands', async () => {
    state.answers = [{ status: 'paid', transactionId: 'TX-1', amount: 100, currency: 'EGP' }];
    const result = await settleCoinOrder(cancelled);
    expect(result.outcome).toBe('cancelled');
    expect(state.credits.length).toBe(0);
  });

  test('is credited by a provider-verified settlement, with allowCancelled on the credit', async () => {
    state.answers = [{ status: 'paid', transactionId: 'TX-5565791887', amount: 100, currency: 'EGP' }];
    const result = await settleCoinOrder(cancelled, { allowCancelled: true });
    expect(result.outcome).toBe('credited');
    expect(state.credits.length).toBe(1);
    expect(state.credits[0]).toEqual({
      coinOrderId: cancelled.id,
      providerTxnId: 'TX-5565791887',
      allowCancelled: true,
    });
  });

  test('settles from the order-level read-back when the session read-back never decides', async () => {
    state.answers = [{ status: 'pending' }, { status: 'pending' }, { status: 'pending' }];
    state.byReference = { paid: true, transactionId: 'TX-5565791887', amount: 100, currency: 'EGP' };
    const result = await settleCoinOrder(cancelled, { allowCancelled: true });
    expect(result.outcome).toBe('credited');
    expect(state.credits[0].providerTxnId).toBe('TX-5565791887');
    expect(state.credits[0].allowCancelled).toBe(true);
  });

  test('is never credited from an amount that does not match the order', async () => {
    state.answers = [{ status: 'paid', transactionId: 'TX-1', amount: 10, currency: 'EGP' }];
    const result = await settleCoinOrder(cancelled, { allowCancelled: true });
    expect(result.outcome).toBe('mismatch');
    expect(state.credits.length).toBe(0);
  });

});

describe('the fee on a credited top-up', () => {
  test('is recorded from the provider transaction the credit used', async () => {
    state.answers = [{ status: 'paid', transactionId: 'TX-5565791887', amount: 100, currency: 'EGP' }];
    await settleCoinOrder({ ...cancelled, status: 'pending' }, { allowCancelled: false });
    expect(state.fees.length).toBe(1);
    expect(state.fees[0]).toEqual({
      orderId: cancelled.id,
      provider: 'kashier',
      gatewayId: 'gw-1',
      providerTxnId: 'TX-5565791887',
      priceEgp: 100,
    });
  });

  test('a pending order credits nothing and records no fee', async () => {
    state.answers = [{ status: 'pending' }, { status: 'pending' }, { status: 'pending' }];
    const result = await settleCoinOrder({ ...cancelled, status: 'pending' });
    expect(result.outcome).toBe('pending');
    expect(state.credits.length).toBe(0);
    expect(state.fees.length).toBe(0);
  });
});
