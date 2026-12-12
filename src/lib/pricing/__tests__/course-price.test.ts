/**
 * The money hole this closes: a course priced only through a custom plan used
 * to read as free (badge from the legacy 0) and could fall back to a 0-amount
 * order when its plan was switched off. These cases pin the rule in both
 * directions: plans win over the legacy column, and a course with no active
 * plan is unavailable rather than free.
 */
import { describe, expect, it } from 'bun:test';
import {
  PLAN_INACTIVE_MESSAGE,
  type PlanPriceRow,
  checkOrderPayable,
  coursePriceBadge,
  resolveCoursePrice,
  subscriptionLabel,
  subscriptionLabelFor,
} from '../course-price';

const plan = (over: Partial<PlanPriceRow> = {}): PlanPriceRow => ({
  id: 'plan-1',
  price: 950,
  is_active: true,
  period_type: 'custom',
  duration_days: 120,
  period_label: 'مخصص',
  ...over,
});

describe('resolveCoursePrice', () => {
  it('keeps the legacy price for a course that has no plans at all', () => {
    expect(resolveCoursePrice(500, [])).toEqual({ source: 'legacy', price: 500, plan: null });
    expect(resolveCoursePrice(0, [])).toEqual({ source: 'legacy', price: 0, plan: null });
    expect(resolveCoursePrice(null, undefined)).toEqual({ source: 'legacy', price: 0, plan: null });
  });

  it('takes the price from the plan, not from a legacy 0', () => {
    const r = resolveCoursePrice(0, [plan()]);
    expect(r.source).toBe('plan');
    expect(r.price).toBe(950);
    expect(r.plan?.id).toBe('plan-1');
  });

  it('uses the first active plan in display order as the default', () => {
    const r = resolveCoursePrice(0, [
      plan({ id: 'off', price: 100, is_active: false }),
      plan({ id: 'first-active', price: 950 }),
      plan({ id: 'second-active', price: 400 }),
    ]);
    expect(r.plan?.id).toBe('first-active');
    expect(r.price).toBe(950);
  });

  it('is unavailable when every plan is switched off, whatever the legacy price says', () => {
    expect(resolveCoursePrice(0, [plan({ is_active: false })])).toEqual({
      source: 'unavailable',
      price: 0,
      plan: null,
    });
    expect(resolveCoursePrice(750, [plan({ is_active: false })]).source).toBe('unavailable');
  });

  it('reads a numeric string price as a number', () => {
    expect(resolveCoursePrice(0, [plan({ price: '950.00' })]).price).toBe(950);
  });
});

describe('coursePriceBadge', () => {
  it('never shows free on a course that has an active paid plan', () => {
    expect(coursePriceBadge(0, [plan()])).toBe('paid');
  });

  it('shows free only when the course really costs nothing', () => {
    expect(coursePriceBadge(0, [])).toBe('free');
    expect(coursePriceBadge(0, [plan({ price: 0 })])).toBe('free');
  });

  it('shows unavailable, not free, when every plan is off', () => {
    expect(coursePriceBadge(0, [plan({ is_active: false })])).toBe('unavailable');
  });

  it('shows paid for a legacy paid course with no plans', () => {
    expect(coursePriceBadge(500, [])).toBe('paid');
  });
});

describe('subscriptionLabel', () => {
  it('names a custom 120-day plan by its own duration, not as monthly', () => {
    expect(subscriptionLabel(120)).toEqual({ kind: 'custom', days: 120 });
  });

  it('keeps monthly and yearly as they are', () => {
    expect(subscriptionLabel(30)).toEqual({ kind: 'monthly' });
    expect(subscriptionLabel(365)).toEqual({ kind: 'yearly' });
  });

  it('treats a missing duration as a custom term rather than guessing monthly', () => {
    expect(subscriptionLabel(null)).toEqual({ kind: 'custom', days: 0 });
    expect(subscriptionLabel(undefined)).toEqual({ kind: 'custom', days: 0 });
  });
});

describe('subscriptionLabelFor', () => {
  it('shows the name the teacher wrote', () => {
    expect(subscriptionLabelFor('باقة الترم', 120)).toEqual({ kind: 'named', name: 'باقة الترم' });
  });

  it('ignores a blank name and falls back to the duration', () => {
    expect(subscriptionLabelFor('   ', 120)).toEqual({ kind: 'custom', days: 120 });
    expect(subscriptionLabelFor(null, 30)).toEqual({ kind: 'monthly' });
  });

  it('shows the days when the plan has no name', () => {
    expect(subscriptionLabelFor(undefined, 120)).toEqual({ kind: 'custom', days: 120 });
  });
});

describe('checkOrderPayable (option B: a switched-off plan stops a sale in flight)', () => {
  it('blocks a pending order whose plan was switched off, without cancelling it', () => {
    const result = checkOrderPayable(plan({ is_active: false }));
    expect(result).toEqual({ payable: false, reason: 'plan_inactive', message: PLAN_INACTIVE_MESSAGE });
    expect(PLAN_INACTIVE_MESSAGE).toContain('لم يتم خصم أي مبلغ');
  });

  it('lets the same order be paid once the teacher switches the plan back on', () => {
    expect(checkOrderPayable(plan({ is_active: true }))).toEqual({ payable: true });
  });

  it('lets a legacy order with no plan snapshot be paid as before', () => {
    expect(checkOrderPayable(null)).toEqual({ payable: true });
    expect(checkOrderPayable(undefined)).toEqual({ payable: true });
  });
});
