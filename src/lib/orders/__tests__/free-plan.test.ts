// =====================================================
// Free-plan activation — synthetic regression test.
//
// Covers the payload the activation RPC receives (amount 0, paid, the plan's own
// days passed through untouched) and the message the student reads back: it must
// report each outcome that happened, never claim activation for something only
// queued or skipped, and never hide the payment step in a mixed request.
// =====================================================

import { describe, it, expect } from 'bun:test';
import { freeActivationPayload, ordersMessage } from '@/lib/orders/free-plan';

describe('free activation payload', () => {
  const base = { orderId: 'order-1', currency: 'EGP', confirmedBy: 'student-1', periodDays: 30 };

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

  it('passes the plan duration through unchanged', () => {
    expect(freeActivationPayload({ ...base, periodDays: 7 }).p_period_days).toBe(7);
    expect(freeActivationPayload({ ...base, periodDays: 365 }).p_period_days).toBe(365);
    // The route owns the `?? 30` fallback; this module must not rewrite a value.
    expect(freeActivationPayload({ ...base, periodDays: 0 }).p_period_days).toBe(0);
  });

  it('stamps the activation time and a null plan id when there is none', () => {
    const at = new Date('2026-12-12T16:00:00.000Z');
    const p = freeActivationPayload({ ...base, planId: null, now: at });
    expect(p.p_raw_payload.activated_at).toBe('2026-12-12T16:00:00.000Z');
    expect(p.p_raw_payload.plan_id).toBeNull();
  });
});

describe('order message', () => {
  it('says the free courses were activated when activation succeeded', () => {
    const msg = ordersMessage([{ amount: 0, status: 'paid', free: true, activated: true }], []);
    expect(msg).toContain('تم تفعيل المقررات المجانية فورًا');
    expect(msg).not.toContain('في انتظار تفعيل');
  });

  it('does not claim activation for a free order that was not activated', () => {
    const msg = ordersMessage([{ amount: 0, status: 'pending', free: true, activated: false }], []);
    expect(msg).toContain('في انتظار تفعيل الوكيل أو المدرس');
    expect(msg).not.toContain('فورًا');
  });

  it('does not claim activation for a paid order, and names the payment step', () => {
    const msg = ordersMessage([{ amount: 500, status: 'pending' }], []);
    expect(msg).toContain('إتمام الدفع');
    expect(msg).not.toContain('فورًا');
  });

  it('keeps the payment step visible in a mixed free + paid request', () => {
    const msg = ordersMessage(
      [{ amount: 0, status: 'paid', free: true, activated: true }, { amount: 500, status: 'pending' }],
      [],
    );
    expect(msg).toContain('تم تفعيل المقررات المجانية فورًا');
    expect(msg).toContain('إتمام الدفع');
  });

  it('does not imply a skipped free order was activated', () => {
    const msg = ordersMessage(
      [{ amount: 0, status: 'paid', free: true, activated: true }],
      [{ amount: 0 }],
    );
    expect(msg).toContain('تم تفعيل المقررات المجانية فورًا');
    expect(msg).toContain('طلبات مجانية معلّقة بالفعل في انتظار التفعيل');
  });

  it('tells a student whose paid orders were all skipped to finish payment', () => {
    const msg = ordersMessage([], [{ amount: 500 }]);
    expect(msg).toContain('قيد الدفع');
    expect(msg).not.toContain('فورًا');
  });

  it('falls back to the generic message when nothing was created or skipped', () => {
    expect(ordersMessage([], [])).toBe('تم إنشاء الطلبات بنجاح.');
  });
});
