import { describe, test, expect } from 'bun:test';
import { resolvePaymobVatRate, PAYMOB_VAT_RATE_DEFAULT, paymobActivationFee } from '@/lib/finance/gateway-fee-posting';

describe('Paymob VAT rate configuration', () => {
  test('defaults to the documented 14%', () => {
    expect(PAYMOB_VAT_RATE_DEFAULT).toBe(0.14);
    expect(resolvePaymobVatRate(undefined)).toBe(0.14);
    expect(resolvePaymobVatRate('')).toBe(0.14);
  });

  test('reads a configured rate', () => {
    expect(resolvePaymobVatRate('0.15')).toBe(0.15);
    expect(resolvePaymobVatRate('0')).toBe(0);
  });

  test('ignores a rate that is not a rate', () => {
    expect(resolvePaymobVatRate('15')).toBe(0.14);
    expect(resolvePaymobVatRate('-1')).toBe(0.14);
    expect(resolvePaymobVatRate('abc')).toBe(0.14);
  });

  test('a reported VAT is still used verbatim, and stays labelled as reported', () => {
    const decision = paymobActivationFee({
      fee: 10,
      vat: 1.5,
      reportedCurrency: 'EGP',
      grossMinor: 10000,
      currency: 'EGP',
      source: 'paymob_trx',
    });
    expect(decision.kind).toBe('post_actual');
    if (decision.kind === 'post_actual') {
      expect(decision.totalMinor).toBe(1150);
      expect(decision.source).toBe('paymob_trx');
    }
  });

  test('a derived VAT is labelled derived, never as confirmed', () => {
    const decision = paymobActivationFee({
      fee: 10,
      vat: null,
      reportedCurrency: 'EGP',
      grossMinor: 10000,
      currency: 'EGP',
      source: 'paymob_trx',
    });
    expect(decision.kind).toBe('post_actual');
    if (decision.kind === 'post_actual') {
      expect(decision.totalMinor).toBe(1140);
      expect(decision.source).toBe('paymob_trx_derived');
    }
  });
});
