import { expect, test } from 'bun:test';
import { inspectGatewayFeeInquiry } from '../gateway-fee-inquiry-evidence';

const egp = (amountMinor: number) => ({ amountMinor, currency: 'EGP' });
const gross = egp(10000);
const kashier = { provider: 'kashier' as const, environment: 'sandbox' as const, gross, raw: { body: { order: { feeTrxAmount: '5.00', feeVatAmount: '0.70' } } } };

test('Kashier detail envelope corroborates fee plus VAT, not the misleading listing fee', () => {
  expect(inspectGatewayFeeInquiry({ ...kashier, settlement: egp(9430) })).toEqual({ kind: 'reported', fee: egp(570) });
  expect(inspectGatewayFeeInquiry({ ...kashier, raw: { body: { feeTrxAmount: 0 } }, settlement: egp(9430) })).toEqual({ kind: 'unavailable' });
});

test('missing and conflicting Kashier evidence stays unposted', () => {
  expect(inspectGatewayFeeInquiry(kashier)).toEqual({ kind: 'unavailable' });
  expect(inspectGatewayFeeInquiry({ ...kashier, settlement: egp(9000) })).toEqual({ kind: 'unavailable' });
});

test('Paymob sample confirms zero without choosing among competing nonzero columns', () => {
  const raw = { amount_cents: 10000, currency: 'EGP', accept_fees_cents_int: 0, vat_cents_int: 0, merchant_commission: 0, purchase_fees: 0, settlement_amount_cents_int: 0 };
  expect(inspectGatewayFeeInquiry({ provider: 'paymob', environment: 'sandbox', gross, raw })).toEqual({ kind: 'reported', fee: egp(0) });
  expect(inspectGatewayFeeInquiry({ provider: 'paymob', environment: 'live', gross, raw })).toEqual({ kind: 'unavailable' });
  expect(inspectGatewayFeeInquiry({ provider: 'paymob', environment: 'sandbox', gross, raw: { ...raw, merchant_commission: 500 } })).toEqual({ kind: 'unavailable' });
  expect(inspectGatewayFeeInquiry({ provider: 'paymob', environment: 'sandbox', gross, raw: { ...raw, settlement_amount_cents_int: 9430 } })).toEqual({ kind: 'unavailable' });
});
