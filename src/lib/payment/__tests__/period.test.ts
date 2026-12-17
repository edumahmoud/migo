import { describe, test, expect } from 'bun:test';
import {
  DEFAULT_PERIOD_DAYS,
  periodEndFromDays,
  resolveOrderPeriodDays,
  resolveOrderPeriodDaysForSubject,
} from '@/lib/payment/period';

const DAY = 24 * 60 * 60 * 1000;

function fakeClient(planDurationDays: number | null, options: { throwOnLookup?: boolean } = {}) {
  const calls: string[] = [];
  return {
    calls,
    from(table: string) {
      calls.push(table);
      const builder: Record<string, unknown> = {};
      const chain = () => builder;
      builder.select = chain;
      builder.eq = chain;
      builder.limit = chain;
      builder.maybeSingle = async () => {
        if (options.throwOnLookup) throw new Error('db down');
        return { data: planDurationDays == null ? null : { duration_days: planDurationDays }, error: null };
      };
      return builder;
    },
  };
}

describe('period resolution', () => {
  test('order snapshot wins', () => {
    expect(resolveOrderPeriodDays({ plan_duration_days: 365 }, 30)).toBe(365);
  });

  test('plan duration is used when the order has no snapshot', () => {
    expect(resolveOrderPeriodDays({ plan_duration_days: null }, 90)).toBe(90);
  });

  test('falls back to the monthly default only when nothing is known', () => {
    expect(resolveOrderPeriodDays({}, null)).toBe(DEFAULT_PERIOD_DAYS);
    expect(resolveOrderPeriodDays(null, null)).toBe(DEFAULT_PERIOD_DAYS);
    expect(DEFAULT_PERIOD_DAYS).toBe(30);
  });

  test('a yearly plan yields a 365-day period, not 30', async () => {
    const client = fakeClient(365);
    const days = await resolveOrderPeriodDaysForSubject(client, { subject_id: 's1', plan_duration_days: null });
    expect(days).toBe(365);
    expect(client.calls).toContain('subject_subscription_plans');
  });

  test('no plan row means the default', async () => {
    const days = await resolveOrderPeriodDaysForSubject(fakeClient(null), { subject_id: 's1' });
    expect(days).toBe(DEFAULT_PERIOD_DAYS);
  });

  test('a lookup failure never blocks activation', async () => {
    const days = await resolveOrderPeriodDaysForSubject(fakeClient(null, { throwOnLookup: true }), { subject_id: 's1' });
    expect(days).toBe(DEFAULT_PERIOD_DAYS);
  });

  test('an order snapshot skips the lookup entirely', async () => {
    const client = fakeClient(30);
    const days = await resolveOrderPeriodDaysForSubject(client, { subject_id: 's1', plan_duration_days: 365 });
    expect(days).toBe(365);
    expect(client.calls).toEqual([]);
  });

  test('period end is computed from the resolved days', () => {
    const from = Date.UTC(2026, 0, 1);
    expect(new Date(periodEndFromDays(30, from)).toISOString()).toBe('2026-01-31T00:00:00.000Z');
    expect(new Date(periodEndFromDays(365, from)).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(new Date(periodEndFromDays(365, from)).getTime() - from).toBe(365 * DAY);
  });
});
