import { describe, test, expect } from 'bun:test';
import { calculateFees, breakdownToJsonb } from '@/lib/fees/calculator';

const fee = { id: 'f1', code: 'payment_service', name_ar: 'رسوم خدمة الدفع', name_en: 'Payment service fee', fee_kind: 'percentage' as const, value: 2.75, fixed_value: 3, sort_order: 10 };

describe('payment service fee (percentage + fixed)', () => {
  test('500 -> 16.75 fee, 516.75 total', () => {
    const r = calculateFees(500, [fee]);
    expect(r.fees_total).toBe(16.75);
    expect(r.grand_total).toBe(516.75);
    expect(breakdownToJsonb(r)[0].fixed_value).toBe(3);
  });
  test('no fixed_value behaves like before', () => {
    const r = calculateFees(100, [{ ...fee, fixed_value: undefined, value: 14 }]);
    expect(r.fees_total).toBe(14);
  });
  test('no fees -> total equals base', () => {
    expect(calculateFees(500, []).grand_total).toBe(500);
  });
});
