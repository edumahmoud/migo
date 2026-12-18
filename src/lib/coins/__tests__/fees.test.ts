import { beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * The fee a gateway actually charged on a coin top-up.
 *
 * Before this, coin revenue carried no fee at all, so every profit figure built on it was too high
 * by the gateway's cut (5.70 EGP on a 100 EGP card top-up in Kashier's test account). The rules
 * pinned down here: the number comes from the provider, never from a guess; an answer that cannot
 * be trusted leaves the row empty for the next attempt; and a stored fee is never overwritten.
 */

const state = {
  gateway: { id: 'gw-1', provider: 'kashier', credentials: { secretKey: 'sk' }, configuration: undefined } as Record<string, unknown> | null,
  feeAnswer: null as Record<string, unknown> | null,
  feeThrows: false,
  updates: [] as Array<Record<string, unknown>>,
  updateError: null as { message: string } | null,
};

mock.module('@/lib/coins/provider', () => ({
  loadCoinGatewayCredentials: async () => state.gateway,
}));

mock.module('@/lib/finance/gateway-fee-actuals', () => ({
  fetchActualGatewayFee: async () => {
    if (state.feeThrows) throw new Error('kashier: transaction not retrievable (401)');
    return state.feeAnswer;
  },
}));

mock.module('@/lib/supabase-server', () => {
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.update = (values: Record<string, unknown>) => { state.updates.push(values); return chain; };
  chain.eq = self;
  chain.is = self;
  chain.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: state.updateError });
  return { supabaseServer: { from: () => chain } };
});

const { recordCoinOrderFee } = await import('@/lib/coins/fees');

const base = {
  orderId: 'order-1',
  provider: 'kashier',
  gatewayId: 'gw-1',
  providerTxnId: 'TX-5565791887',
  priceEgp: 100,
};

beforeEach(() => {
  state.gateway = { id: 'gw-1', provider: 'kashier', credentials: { secretKey: 'sk' }, configuration: undefined };
  state.feeAnswer = { fee: 5, vat: 0.7, currency: 'EGP', source: 'kashier_trx', raw: {} };
  state.feeThrows = false;
  state.updates = [];
  state.updateError = null;
});

describe('recordCoinOrderFee', () => {
  test('stores the provider figure and its VAT on the order', async () => {
    const result = await recordCoinOrderFee(base);
    expect(result.recorded).toBe(true);
    expect(result.fee).toBe(5);
    expect(result.vat).toBe(0.7);
    expect(result.total).toBe(5.7);
    expect(state.updates.length).toBe(1);
    expect(state.updates[0]).toMatchObject({ gateway_fee: 5, gateway_fee_vat: 0.7, gateway_fee_source: 'kashier_trx' });
  });

  test('a sandbox or manual top-up has no gateway fee to read', async () => {
    const result = await recordCoinOrderFee({ ...base, provider: 'sandbox' });
    expect(result).toEqual({ recorded: false, reason: 'not_a_provider_order' });
    expect(state.updates.length).toBe(0);
  });

  test('no provider transaction id means nothing to ask about', async () => {
    const result = await recordCoinOrderFee({ ...base, providerTxnId: null });
    expect(result).toEqual({ recorded: false, reason: 'no_transaction' });
    expect(state.updates.length).toBe(0);
  });

  test('a gateway that will not answer writes nothing — no guessed fee', async () => {
    state.feeThrows = true;
    const result = await recordCoinOrderFee(base);
    expect(result.recorded).toBe(false);
    expect(result.reason).toBe('provider_error');
    // The provider's own answer travels with the refusal: "provider_error" alone diagnoses nothing.
    expect(result.detail).toContain('401');
    expect(state.updates.length).toBe(0);
  });

  test('a fee larger than the charge is refused, not stored', async () => {
    state.feeAnswer = { fee: 105, vat: 0, currency: 'EGP', source: 'kashier_trx', raw: {} };
    const result = await recordCoinOrderFee(base);
    expect(result.recorded).toBe(false);
    expect(result.reason).toBe('fee_exceeds_charge');
    expect(state.updates.length).toBe(0);
  });

  test('a write failure is reported, not swallowed', async () => {
    state.updateError = { message: 'permission denied' };
    const result = await recordCoinOrderFee(base);
    expect(result.recorded).toBe(false);
    expect(result.reason).toBe('write_failed');
  });
});
