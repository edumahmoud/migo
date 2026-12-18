import { describe, expect, test } from 'bun:test';
import {
  FUNCTION_CEILING_MS,
  MAX_AI_BUDGET_MS,
  MIN_AI_BUDGET_MS,
  RESPONSE_RESERVE_MS,
  aiBudgetFor,
  partialNotice,
  refineDeadlineFor,
} from '@/lib/ai/budget';

/**
 * The budget has to leave room to answer. The old flat 53s started after auth and
 * ignored what had already been spent, so a slow request was killed by the
 * platform at 60s and the user got nothing at all.
 */

describe('aiBudgetFor', () => {
  test('a fresh request gets the full ceiling, not more', () => {
    expect(aiBudgetFor(0)).toBe(MAX_AI_BUDGET_MS);
    expect(aiBudgetFor(1_000)).toBe(MAX_AI_BUDGET_MS);
  });

  test('time already spent is taken off the model budget', () => {
    expect(aiBudgetFor(10_000)).toBe(FUNCTION_CEILING_MS - RESPONSE_RESERVE_MS - 10_000);
    expect(aiBudgetFor(20_000)).toBe(35_000);
  });

  test('the reserve is always kept: budget + spent never reaches the ceiling', () => {
    for (const spent of [0, 5_000, 15_000, 25_000, 35_000, 40_000]) {
      const budget = aiBudgetFor(spent);
      expect(budget).toBeGreaterThan(0);
      expect(spent + budget).toBeLessThanOrEqual(FUNCTION_CEILING_MS - RESPONSE_RESERVE_MS);
    }
  });

  test('a request with no usable time left gets zero, so the route answers instead of starting', () => {
    expect(aiBudgetFor(55_000)).toBe(0);
    expect(aiBudgetFor(90_000)).toBe(0);
    expect(aiBudgetFor(-5)).toBe(MAX_AI_BUDGET_MS);
  });
});

describe('refineDeadlineFor', () => {
  test('the deadline sits inside what is left of the function, not past it', () => {
    const started = 1_000_000;
    const now = started + 5_000;
    const deadline = refineDeadlineFor(started, now);
    expect(deadline).toBeGreaterThan(now);
    expect(deadline).toBeLessThan(started + FUNCTION_CEILING_MS - RESPONSE_RESERVE_MS);
  });

  test('a job that starts late still gets a floor while time remains', () => {
    const started = 0;
    const now = 40_000;
    expect(refineDeadlineFor(started, now) - now).toBeGreaterThanOrEqual(MIN_AI_BUDGET_MS);
  });

  test('a job with no time left gets a deadline of now', () => {
    expect(refineDeadlineFor(0, 56_000)).toBe(56_000);
  });
});

describe('partialNotice', () => {
  test('it says the text is partial and what to do about it', () => {
    const notice = partialNotice();
    expect(notice.partial).toBe(true);
    expect(notice.warning).toContain('جزئي');
    expect(notice.warning).toContain('جرّب');
  });
});
