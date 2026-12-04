import { describe, expect, it } from 'bun:test';
import { maskNumber, paymentMethodFromSourceData, paymentMethodRows } from '../payment-method';

describe('payment method for receipts', () => {
  it('card: type and last 4 only', () => {
    const m = paymentMethodFromSourceData({ type: 'card', sub_type: 'MasterCard', pan: '2346' });
    expect(m).toEqual({ kind: 'card', masked: '•••• 2346' });
    expect(paymentMethodRows(m)).toEqual([['وسيلة الدفع', 'بطاقة'], ['رقم البطاقة', '•••• 2346']]);
  });
  it('wallet: masked phone, never the full number', () => {
    const m = paymentMethodFromSourceData({ type: 'wallet', sub_type: 'wallet', pan: '01012345678' });
    expect(m).toEqual({ kind: 'wallet', masked: '01•••••5678' });
    expect(JSON.stringify(m)).not.toContain('01012345678');
  });
  it('masked pan from Paymob keeps last 4 only', () => {
    expect(maskNumber('card', 'xxxx-xxxx-xxxx-2346')).toBe('•••• 2346');
  });
  it('nothing stored: no rows', () => {
    expect(paymentMethodFromSourceData(undefined)).toBeUndefined();
    expect(paymentMethodRows(undefined)).toEqual([]);
    expect(paymentMethodRows({ foo: 1 })).toEqual([]);
  });
});
