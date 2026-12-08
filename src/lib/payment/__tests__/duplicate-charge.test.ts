import { describe, expect, it } from 'bun:test';
import { duplicateChargeEventKey, isDifferentCharge } from '../duplicate-charge';

const order = '11111111-2222-3333-4444-555555555555';

describe('isDifferentCharge', () => {
  it('treats the same bare transaction as the same charge', () => {
    expect(isDifferentCharge('590765698', ['590765698'], order)).toBe(false);
  });
  it('treats the same transaction in the session shape as the same charge', () => {
    expect(isDifferentCharge('590765698', [`590765698:${order}`], order)).toBe(false);
  });
  it('flags a second, different transaction', () => {
    expect(isDifferentCharge('590765699', ['590765698'], order)).toBe(true);
    expect(isDifferentCharge('590765699', [`590765698:${order}`], order)).toBe(true);
  });
  it('says nothing when there is no incoming id or no recorded payment', () => {
    expect(isDifferentCharge(null, ['590765698'], order)).toBe(false);
    expect(isDifferentCharge('  ', ['590765698'], order)).toBe(false);
    expect(isDifferentCharge('590765699', [], order)).toBe(false);
    expect(isDifferentCharge('590765699', [null, undefined], order)).toBe(false);
  });
});

describe('duplicateChargeEventKey', () => {
  it('is stable per (provider, transaction, order)', () => {
    expect(duplicateChargeEventKey('Paymob', '590765699', order)).toBe(`dup-charge:paymob:590765699:${order}`);
  });
});
