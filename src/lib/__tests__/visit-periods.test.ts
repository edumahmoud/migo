import { describe, expect, it } from 'bun:test';
import { changePct, normalizePeriod, periodWindow } from '../visit-periods';

describe('normalizePeriod', () => {
  it('accepts the three periods', () => {
    expect(normalizePeriod('day')).toBe('day');
    expect(normalizePeriod(' YEAR ')).toBe('year');
  });
  it('defaults to today', () => {
    expect(normalizePeriod('week')).toBe('day');
    expect(normalizePeriod(null)).toBe('day');
  });
});

describe('periodWindow', () => {
  const now = new Date('2026-12-11T10:30:00Z'); // 12:30 in Cairo

  it('starts the day at Cairo midnight', () => {
    expect(periodWindow('day', now).start.toISOString()).toBe('2026-12-10T22:00:00.000Z');
  });

  it('starts the month on the 1st in Cairo', () => {
    expect(periodWindow('month', now).start.toISOString()).toBe('2026-11-30T22:00:00.000Z');
  });

  it('starts the year on 1 January in Cairo', () => {
    expect(periodWindow('year', now).start.toISOString()).toBe('2025-12-31T22:00:00.000Z');
  });

  it('compares against a window of exactly the same length', () => {
    for (const period of ['day', 'month', 'year'] as const) {
      const w = periodWindow(period, now);
      expect(w.end.getTime() - w.start.getTime()).toBe(w.start.getTime() - w.previousStart.getTime());
    }
  });
});

describe('changePct', () => {
  it('reports a rise and a fall', () => {
    expect(changePct(15, 10)).toEqual({ pct: 50, direction: 'up' });
    expect(changePct(5, 10)).toEqual({ pct: -50, direction: 'down' });
    expect(changePct(10, 10)).toEqual({ pct: 0, direction: 'flat' });
  });
  it('refuses to invent a percentage when there is nothing to compare', () => {
    expect(changePct(7, 0)).toEqual({ pct: null, direction: 'none' });
    expect(changePct(0, 0)).toEqual({ pct: null, direction: 'none' });
  });
});
