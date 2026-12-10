import { describe, expect, it } from 'bun:test';
import { isTeacherVisibleOrder } from '../order-visibility';

describe('isTeacherVisibleOrder', () => {
  it('hides an order the student created without starting a payment', () => {
    expect(isTeacherVisibleOrder({ provider: 'pending_gateway', payment_attempt_at: null }, false)).toBe(false);
  });

  it('shows an order once a payment attempt started', () => {
    expect(
      isTeacherVisibleOrder({ provider: 'pending_gateway', payment_attempt_at: '2026-12-10T15:00:00.000Z' }, false),
    ).toBe(true);
  });

  it('always shows a free order, which has nothing to pay', () => {
    expect(isTeacherVisibleOrder({ provider: 'free', payment_attempt_at: null }, false)).toBe(true);
  });

  it('always shows an order the student asked to activate manually', () => {
    expect(isTeacherVisibleOrder({ provider: 'pending_gateway', payment_attempt_at: null }, true)).toBe(true);
  });
});
