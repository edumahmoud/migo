// =====================================================
// Free-plan activation — synthetic regression test.
//
// Covers the two things a student actually experiences on a zero-price plan:
// the payload the activation RPC receives (amount 0, paid, the plan's own days)
// and the message that comes back (it must say "activated", not "waiting").
// =====================================================

import { describe, it, expect } from 'bun:test';
import { freeActivationPayload, ordersMessage } from '@/lib/orders/free-plan';

describe('free activation payload', () => {
  const base = { orderId: 'order-1', currency: 'EGP', confirmedBy: 'student-1' };

  it('activates at zero amount, marked paid, with the plan id', () => {
    const p = freeActivationPayload({ ...base, periodDays: 45, planId: 'plan-9' });
    expect(p.p_amount).toBe(0);
    expect(p.p_status).toBe('paid');
    expect(p.p_order_id).toBe('order-1');
    expect(p.p_provider_payment_id).toBe('free_order-1');
    expect(p.p_currency).toBe('EGP');
    expect(p.p_confirmed_by).toBe('student-1');
    expect(p.p_period_days).toBe(45);
    expect(p.p_raw_payload.free_activation).toBe(true);
    expect(p.p_raw_payload.plan_id).toBe('plan-9');
  });

  it('grants the plan duration, not a fixed default', () => {
    expect(freeActivationPayload({ ...base, periodDays: 7 }).p_period_days).toBe(7);
    expect(freeActivationPayload({ ...base, periodDays: 365 }).p_period_days).toBe(365);
  });

  it('falls back to 30 days only when the plan has no usable duration', () => {
    expect(freeActivationPayload({ ...base, periodDays: null }).p_period_days).toBe(30);
    expect(freeActivationPayload({ ...base, periodDays: undefined }).p_period_days).toBe(30);
    expect(freeActivationPayload({ ...base, periodDays: 0 }).p_period_days).toBe(30);
    expect(freeActivationPayload({ ...base, periodDays: -5 }).p_period_days).toBe(30);
    expect(freeActivationPayload({ ...base, periodDays: Number.NaN }).p_period_days).toBe(30);
  });

  it('stamps the activation time and a null plan id when there is none', () => {
    const at = new Date('2026-12-12T16:00:00.000Z');
    const p = freeActivationPayload({ ...base, periodDays: 30, planId: null, now: at });
    expect(p.p_raw_payload.activated_at).toBe('2026-12-12T16:00:00.000Z');
    expect(p.p_raw_payload.plan_id).toBeNull();
  });
});

describe('order message', () => {
  it('says the free courses were activated when activation succeeded', () => {
    const msg = ordersMessage([{ amount: 0, status: 'paid', free: true, activated: true }], []);
    expect(msg).toContain('تم تفعيل');
    expect(msg).not.toContain('في انتظار تفعيل');
  });

  it('keeps the waiting copy for a free order that was not activated', () => {
    const msg = ordersMessage([{ amount: 0, status: 'pending', free: true, activated: false }], []);
    expect(msg).toContain('في انتظار تفعيل');
  });

  it('does not claim activation when a paid order was created', () => {
    const msg = ordersMessage([{ amount: 500, status: 'pending' }], []);
    expect(msg).toContain('بعد موافقة الوكيل/المدرس أو بعد إتمام الدفع');
    expect(msg).not.toContain('فورًا');
  });

  it('tells a student whose free orders were all skipped that they are waiting', () => {
    const msg = ordersMessage([], [{ amount: 0 }]);
    expect(msg).toContain('بانتظار تفعيل');
  });

  it('tells a student whose paid orders were all skipped to finish payment', () => {
    const msg = ordersMessage([], [{ amount: 500 }]);
    expect(msg).toContain('قيد الدفع');
  });

  it('prefers the activation copy when free and paid orders are created together', () => {
    const msg = ordersMessage(
      [{ amount: 0, status: 'paid', free: true, activated: true }, { amount: 500, status: 'pending' }],
      [],
    );
    expect(msg).toContain('تم تفعيل');
  });
});
