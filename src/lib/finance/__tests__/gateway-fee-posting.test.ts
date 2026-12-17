import { describe, expect, it, test } from 'bun:test';
import {
  kashierActivationFee,
  ledgerFeeArgument,
  paymobActivationFee,
  splitDeductedFee,
} from '@/lib/finance/gateway-fee-posting';

// The shape Kashier's detail endpoint returned for sandbox transaction
// TX-5565791846: 100 EGP charged, fee 5.00 + VAT 0.70, settled 94.30.
const KASHIER_DETAIL = {
  status: 'SUCCESS',
  body: {
    order: {
      amount: '100.00',
      currency: 'EGP',
      feeTrxAmount: '5.00',
      feeVatAmount: '0.70',
    },
  },
};

describe('the fee Kashier reports for a verified transaction', () => {
  test('posts fee + VAT as one figure in piastres', () => {
    const decision = kashierActivationFee({ raw: KASHIER_DETAIL, grossMinor: 10000, currency: 'EGP' });
    expect(decision).toEqual({ kind: 'post_actual', totalMinor: 570, source: 'kashier_trx' });
  });

  test('accepts the figure when the settlement agrees with it', () => {
    const decision = kashierActivationFee({
      raw: KASHIER_DETAIL,
      grossMinor: 10000,
      currency: 'EGP',
      settlementMinor: 9430,
    });
    expect(decision).toEqual({ kind: 'post_actual', totalMinor: 570, source: 'kashier_trx' });
  });

  test('refuses the figure when the settlement contradicts it', () => {
    const decision = kashierActivationFee({
      raw: KASHIER_DETAIL,
      grossMinor: 10000,
      currency: 'EGP',
      settlementMinor: 9500,
    });
    expect(decision).toEqual({ kind: 'post_configured', reason: 'settlement_contradicts' });
  });

  test('a missing VAT field is not read as zero VAT', () => {
    const raw = { body: { order: { feeTrxAmount: '5.00' } } };
    expect(kashierActivationFee({ raw, grossMinor: 10000, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'fee_components_missing',
    });
  });

  test('a malformed amount is not parsed into a number', () => {
    const raw = { body: { order: { feeTrxAmount: '5,00', feeVatAmount: '0.70' } } };
    expect(kashierActivationFee({ raw, grossMinor: 10000, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'fee_components_missing',
    });
  });

  test('another currency is refused', () => {
    const raw = { body: { order: { feeTrxAmount: '5.00', feeVatAmount: '0.70', currency: 'USD' } } };
    expect(kashierActivationFee({ raw, grossMinor: 10000, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'currency_mismatch',
    });
  });

  test('a fee larger than the charge is refused', () => {
    const raw = { body: { order: { feeTrxAmount: '120.00', feeVatAmount: '0.70' } } };
    expect(kashierActivationFee({ raw, grossMinor: 10000, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'fee_exceeds_charge',
    });
  });

  test('the list envelope is not used as fee evidence', () => {
    // The list endpoint reports feeTrxAmount 0 for a transaction that was charged.
    const list = { response: [{ transactionId: 'TX-5565791846', feeTrxAmount: 0, pccFees: { settledAmount: '94.30' } }] };
    expect(kashierActivationFee({ raw: list, grossMinor: 10000, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'fee_components_missing',
    });
  });

  test('a zero only counts when the settlement confirms it', () => {
    const raw = { body: { order: { feeTrxAmount: '0.00', feeVatAmount: '0.00' } } };
    expect(kashierActivationFee({ raw, grossMinor: 10000, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'zero_unconfirmed',
    });
    expect(kashierActivationFee({ raw, grossMinor: 10000, currency: 'EGP', settlementMinor: 10000 })).toEqual({
      kind: 'post_actual',
      totalMinor: 0,
      source: 'kashier_trx',
    });
  });

  test('a gross that is not a positive integer is not evidence of anything', () => {
    expect(kashierActivationFee({ raw: KASHIER_DETAIL, grossMinor: 0, currency: 'EGP' })).toEqual({
      kind: 'post_configured',
      reason: 'no_transaction',
    });
  });
});

describe('the deducted-fee split matches the database function', () => {
  test('the teacher bears the whole fee at 100%', () => {
    expect(splitDeductedFee(570, 100)).toEqual({ teacherMinor: 570, platformMinor: 0 });
  });

  test('the platform bears the whole fee at 0%', () => {
    expect(splitDeductedFee(570, 0)).toEqual({ teacherMinor: 0, platformMinor: 570 });
  });

  test('an even split is even', () => {
    expect(splitDeductedFee(570, 50)).toEqual({ teacherMinor: 285, platformMinor: 285 });
  });

  test('rounding lands on the piastre and the platform takes the remainder', () => {
    // ROUND(5.70 * 33.33 / 100, 2) = 1.90
    expect(splitDeductedFee(570, 33.33)).toEqual({ teacherMinor: 190, platformMinor: 380 });
  });

  test('the two shares always add up to the fee', () => {
    for (const total of [1, 7, 99, 570, 12345]) {
      for (const share of [0, 12.5, 33.33, 50, 99.99, 100]) {
        const split = splitDeductedFee(total, share);
        expect(split).not.toBeNull();
        expect(split!.teacherMinor + split!.platformMinor).toBe(total);
        expect(split!.teacherMinor).toBeGreaterThanOrEqual(0);
        expect(split!.platformMinor).toBeGreaterThanOrEqual(0);
      }
    }
  });

  test('a share outside 0..100 is refused', () => {
    expect(splitDeductedFee(570, -1)).toBeNull();
    expect(splitDeductedFee(570, 100.5)).toBeNull();
    expect(splitDeductedFee(-1, 50)).toBeNull();
  });
});

describe('what the activation is told', () => {
  test('a reported fee is passed through with its source', () => {
    expect(ledgerFeeArgument({ kind: 'post_actual', totalMinor: 570, source: 'kashier_trx' })).toEqual({
      actualMinor: 570,
      source: 'kashier_trx',
    });
  });

  test('no evidence passes nothing, so the configured figure is used', () => {
    expect(ledgerFeeArgument({ kind: 'post_configured', reason: 'provider_not_wired' })).toEqual({
      actualMinor: null,
      source: null,
    });
  });
});

// Paymob: merchant_commission is the documented commission field, no VAT field is
// documented, and a zero is never posted (a Paymob sandbox transaction reports zeros).
describe('paymobActivationFee', () => {
  const base = { fee: 5.7 as number | null, vat: null as number | null, reportedCurrency: 'EGP' as string | null, grossMinor: 95000, currency: 'EGP' };

  it('derives the VAT at Paymob\'s stated 14% when it reports a fee but no VAT, and says so', () => {
    // 5.70 fee + 14% (0.798 → 0.80) = 6.50
    expect(paymobActivationFee(base)).toEqual({ kind: 'post_actual', totalMinor: 650, source: 'paymob_inquiry_derived' });
  });

  it('uses a reported VAT as-is, and does not label it derived', () => {
    expect(paymobActivationFee({ ...base, fee: 5, vat: 0.7 })).toEqual({ kind: 'post_actual', totalMinor: 570, source: 'paymob_inquiry' });
  });

  it('never posts a zero', () => {
    expect(paymobActivationFee({ ...base, fee: 0 })).toEqual({ kind: 'post_configured', reason: 'zero_unconfirmed' });
  });

  it('falls back when Paymob reports no commission at all', () => {
    expect(paymobActivationFee({ ...base, fee: null })).toEqual({ kind: 'post_configured', reason: 'fee_components_missing' });
  });

  it('refuses another currency', () => {
    expect(paymobActivationFee({ ...base, reportedCurrency: 'USD' })).toEqual({ kind: 'post_configured', reason: 'currency_mismatch' });
  });

  it('refuses a fee larger than the charge', () => {
    expect(paymobActivationFee({ ...base, fee: 1000 })).toEqual({ kind: 'post_configured', reason: 'fee_exceeds_charge' });
  });

  it('refuses a malformed fee', () => {
    expect(paymobActivationFee({ ...base, fee: -1 })).toEqual({ kind: 'post_configured', reason: 'fee_malformed' });
  });
});
