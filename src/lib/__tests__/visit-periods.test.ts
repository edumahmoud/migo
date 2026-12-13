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

describe('the last seven and thirty days', () => {
  const now = new Date('2026-12-11T10:30:00Z'); // 12:30 in Cairo

  it('starts seven Cairo days back, today included', () => {
    const w = periodWindow('7d', now);
    // 5 Dec 00:00 Cairo through now: today plus the six days before it.
    expect(w.start.toISOString()).toBe('2026-12-04T22:00:00.000Z');
    expect(w.end.toISOString()).toBe(now.toISOString());
  });

  it('starts thirty Cairo days back', () => {
    const w = periodWindow('30d', now);
    expect(w.start.toISOString()).toBe('2026-11-11T22:00:00.000Z');
  });

  it('still compares against a window of the same length', () => {
    for (const period of ['7d', '30d'] as const) {
      const w = periodWindow(period, now);
      expect(w.end.getTime() - w.start.getTime()).toBe(w.start.getTime() - w.previousStart.getTime());
    }
  });
});

describe('a custom range', () => {
  const now = new Date('2026-12-11T10:30:00Z');

  it('covers both dates whole, in Cairo', () => {
    const w = periodWindow('custom', now, { from: '2026-12-01', to: '2026-12-03' });
    expect(w.start.toISOString()).toBe('2026-11-30T22:00:00.000Z');
    // The end is the start of 4 December, so the 3rd is counted in full.
    expect(w.end.toISOString()).toBe('2026-12-03T22:00:00.000Z');
    expect(w.end.getTime() - w.start.getTime()).toBe(3 * 86_400_000);
  });

  it('falls back to the last seven days when a date is unusable', () => {
    const fallback = periodWindow('7d', now);
    for (const range of [
      { from: 'not-a-date', to: '2026-12-03' },
      { from: '2026-12-03', to: '' },
      { from: '2026-12-05', to: '2026-12-01' },
      {},
    ]) {
      expect(periodWindow('custom', now, range).start.toISOString()).toBe(fallback.start.toISOString());
    }
  });

  it('clamps a range longer than a year to its most recent year', () => {
    const w = periodWindow('custom', now, { from: '2020-01-01', to: '2026-12-03' });
    expect(w.end.getTime() - w.start.getTime()).toBe(366 * 86_400_000);
  });

  it('accepts a single day, and that day is a full day', () => {
    const w = periodWindow('custom', now, { from: '2026-12-01', to: '2026-12-01' });
    expect(w.end.getTime() - w.start.getTime()).toBe(86_400_000);
  });
});

describe('an empty day', () => {
  it('has no window of zero length, so the series still has a bucket for it', () => {
    // The zero fill itself happens in the visits_series SQL, which generates every
    // Cairo day in the window; what the window owes it is a start strictly before end.
    const w = periodWindow('custom', new Date('2026-12-11T10:30:00Z'), { from: '2026-12-01', to: '2026-12-01' });
    expect(w.start.getTime()).toBeLessThan(w.end.getTime());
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
