import { describe, expect, mock, test } from 'bun:test';

/**
 * Paymob reports the transaction fee and its VAT in the callback it posts. These
 * assertions use a Paymob-shaped transaction object: the fee is read from the
 * callback when it is there, the inquiry endpoint is asked only when it is not, and a
 * zero fee is never posted as if the payment had been free.
 */

const gatewayRow = {
  id: 'gw-1',
  provider: 'paymob',
  environment: 'sandbox',
  credentials: { apiKey: 'k', integrationId: '1', iframeId: '2' },
  configuration: { mode: 'test' },
};

mock.module('@/lib/payment/repository', () => ({
  getGatewayById: async () => gatewayRow,
}));

mock.module('@/lib/supabase-server', () => {
  // The activation writes the gateway reference and the ledger order id with fire-and-
  // forget chains; the stub has to be awaitable at every step.
  const thenable = (): Record<string, unknown> => {
    const node: Record<string, unknown> = {
      eq: () => thenable(),
      is: () => thenable(),
      then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
    };
    return node;
  };
  return { supabaseServer: { from: () => ({ update: () => thenable() }) } };
});

const { paymobFeeFromPayload } = await import('@/lib/finance/gateway-fee-actuals');
const { activationFeeParams } = await import('@/lib/finance/activation-fee');

const sandboxTransaction = {
  id: 421337,
  amount_cents: 50000,
  currency: 'EGP',
  merchant_commission: 1450,
  vat: 203,
  order: { id: 99887 },
};

describe('paymob fee from the callback', () => {
  test('reads the fee and VAT out of the transaction object', () => {
    const fee = paymobFeeFromPayload(sandboxTransaction);
    expect(fee).not.toBeNull();
    expect(fee?.fee).toBe(14.5);
    expect(fee?.vat).toBe(2.03);
    expect(fee?.currency).toBe('EGP');
    expect(fee?.source).toBe('paymob_trx');
    expect(fee?.gatewayOrderId).toBe('99887');
  });

  test('accepts the wrapped obj shape Paymob also posts', () => {
    const fee = paymobFeeFromPayload({ obj: sandboxTransaction });
    expect(fee?.fee).toBe(14.5);
  });

  test('returns null when the payload carries no fee, so the inquiry is asked', () => {
    expect(paymobFeeFromPayload({ id: 1, amount_cents: 1000, currency: 'EGP' })).toBeNull();
  });

  test('activation posts fee + VAT and skips the inquiry call entirely', async () => {
    let inquiryCalls = 0;
    const params = await activationFeeParams({
      gatewayId: 'gw-1',
      transactionId: '421337',
      currency: 'EGP',
      orderId: 'ord-1',
      siblings: [{ id: 'ord-1', paidMinor: 50000 }],
      providerFee: paymobFeeFromPayload(sandboxTransaction),
      onFailure: async () => undefined,
      fetchFee: async () => {
        inquiryCalls++;
        return { fee: 99, vat: 0, currency: 'EGP', source: 'paymob_inquiry', gatewayOrderId: null, raw: {} };
      },
    });
    expect(inquiryCalls).toBe(0);
    expect(params.p_actual_gateway_fee).toBe(16.53);
    expect(params.p_actual_fee_source).toBe('paymob_trx');
  });

  test('falls back to the inquiry when the callback had no fee', async () => {
    let inquiryCalls = 0;
    const params = await activationFeeParams({
      gatewayId: 'gw-1',
      transactionId: '421337',
      currency: 'EGP',
      orderId: 'ord-1',
      siblings: [{ id: 'ord-1', paidMinor: 50000 }],
      providerFee: null,
      onFailure: async () => undefined,
      fetchFee: async () => {
        inquiryCalls++;
        return { fee: 14.5, vat: 2.03, currency: 'EGP', source: 'paymob_inquiry', gatewayOrderId: null, raw: {} };
      },
    });
    expect(inquiryCalls).toBe(1);
    expect(params.p_actual_gateway_fee).toBe(16.53);
    expect(params.p_actual_fee_source).toBe('paymob_inquiry');
  });

  test('a zero fee is never posted as a real fee', async () => {
    const params = await activationFeeParams({
      gatewayId: 'gw-1',
      transactionId: '421337',
      currency: 'EGP',
      orderId: 'ord-1',
      siblings: [{ id: 'ord-1', paidMinor: 50000 }],
      providerFee: paymobFeeFromPayload({ ...sandboxTransaction, merchant_commission: 0, vat: 0 }),
      onFailure: async () => undefined,
      fetchFee: async () => ({ fee: 0, vat: 0, currency: 'EGP', source: 'paymob_inquiry', gatewayOrderId: null, raw: {} }),
    });
    expect(params.p_actual_gateway_fee).toBeNull();
    expect(params.p_actual_fee_source).toBeNull();
  });
});

describe('paymob VAT when the provider sends a fee but no vat field', () => {
  test('derives 14% from the fee and labels it as derived', async () => {
    const params = await activationFeeParams({
      gatewayId: 'gw-1',
      transactionId: '421337',
      currency: 'EGP',
      orderId: 'ord-1',
      siblings: [{ id: 'ord-1', paidMinor: 50000 }],
      // Paymob sent merchant_commission but no vat key at all.
      providerFee: paymobFeeFromPayload({ ...sandboxTransaction, vat: undefined }),
      onFailure: async () => undefined,
      fetchFee: async () => {
        throw new Error('the inquiry must not be called when the callback has a fee');
      },
    });
    // 14.50 fee + 14% of it (2.03) = 16.53
    expect(params.p_actual_gateway_fee).toBe(16.53);
    expect(params.p_actual_fee_source).toBe('paymob_trx_derived');
  });

  test('a reported VAT is used as-is and is not labelled derived', async () => {
    const params = await activationFeeParams({
      gatewayId: 'gw-1',
      transactionId: '421337',
      currency: 'EGP',
      orderId: 'ord-1',
      siblings: [{ id: 'ord-1', paidMinor: 50000 }],
      providerFee: paymobFeeFromPayload(sandboxTransaction),
      onFailure: async () => undefined,
      fetchFee: async () => { throw new Error('unexpected'); },
    });
    expect(params.p_actual_gateway_fee).toBe(16.53);
    expect(params.p_actual_fee_source).toBe('paymob_trx');
  });

  test('the inquiry path labels its derived VAT the same honest way', async () => {
    const params = await activationFeeParams({
      gatewayId: 'gw-1',
      transactionId: '421337',
      currency: 'EGP',
      orderId: 'ord-1',
      siblings: [{ id: 'ord-1', paidMinor: 50000 }],
      providerFee: null,
      onFailure: async () => undefined,
      fetchFee: async () => ({ fee: 14.5, vat: null, currency: 'EGP', source: 'paymob_inquiry', gatewayOrderId: null, raw: {} }),
    });
    expect(params.p_actual_gateway_fee).toBe(16.53);
    expect(params.p_actual_fee_source).toBe('paymob_inquiry_derived');
  });
});
