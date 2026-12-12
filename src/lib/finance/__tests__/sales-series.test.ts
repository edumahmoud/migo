import { describe, expect, test } from 'bun:test';
import { buildSalesSeries, hasTrend } from '../sales-series';

const row = (created_at: string, subscription_total: number | null, gross_amount = 0) => ({
  created_at,
  subscription_total,
  gross_amount,
});

describe('buildSalesSeries', () => {
  test('one point per day, oldest first, amounts summed inside the day', () => {
    const series = buildSalesSeries([
      row('2026-12-11T09:00:00Z', 525),
      row('2026-12-08T10:00:00Z', 525),
      row('2026-12-11T18:30:00Z', 525),
      row('2026-12-09T07:15:00Z', 525),
    ]);
    expect(series).toEqual([
      { day: '2026-12-08', total: 525 },
      { day: '2026-12-09', total: 525 },
      { day: '2026-12-11', total: 1050 },
    ]);
  });

  test('the series sums to the same figure the card shows', () => {
    const rows = [
      row('2026-12-08T10:00:00Z', 525),
      row('2026-12-09T10:00:00Z', 525),
      row('2026-12-10T10:00:00Z', 525),
      row('2026-12-11T10:00:00Z', 525),
      row('2026-12-11T12:00:00Z', 525),
      row('2026-12-11T14:00:00Z', 525),
    ];
    const series = buildSalesSeries(rows);
    const total = rows.reduce((a, r) => a + Number(r.subscription_total), 0);
    expect(series.reduce((a, p) => a + p.total, 0)).toBe(total);
    expect(total).toBe(3150);
  });

  test('falls back to gross_amount when subscription_total is absent, like the card total', () => {
    const series = buildSalesSeries([row('2026-12-08T10:00:00Z', null, 300), row('2026-12-09T10:00:00Z', null, 200)]);
    expect(series).toEqual([
      { day: '2026-12-08', total: 300 },
      { day: '2026-12-09', total: 200 },
    ]);
  });

  test('a refunded sale stays in the line, because the card total counts it too', () => {
    const rows = [
      { ...row('2026-12-08T10:00:00Z', 525), status: 'refunded' },
      { ...row('2026-12-09T10:00:00Z', 525), status: 'paid' },
    ];
    expect(buildSalesSeries(rows).reduce((a, p) => a + p.total, 0)).toBe(1050);
  });

  test('rows without a usable date are skipped instead of landing on today', () => {
    const series = buildSalesSeries([
      row('', 525),
      { subscription_total: 525 },
      row('not-a-date', 525),
      row('2026-12-09T10:00:00Z', 525),
    ]);
    expect(series).toEqual([{ day: '2026-12-09', total: 525 }]);
  });

  test('empty and missing input give an empty series', () => {
    expect(buildSalesSeries([])).toEqual([]);
    expect(buildSalesSeries(null)).toEqual([]);
    expect(buildSalesSeries(undefined)).toEqual([]);
  });

  test('amounts keep two decimals without float drift', () => {
    const series = buildSalesSeries([
      row('2026-12-08T10:00:00Z', 0.1),
      row('2026-12-08T11:00:00Z', 0.2),
    ]);
    expect(series).toEqual([{ day: '2026-12-08', total: 0.3 }]);
  });
});

describe('hasTrend', () => {
  test('a single day has no trend to draw', () => {
    expect(hasTrend([{ day: '2026-12-08', total: 3150 }])).toBe(false);
  });

  test('a flat run has no trend to draw', () => {
    expect(hasTrend([{ day: '2026-12-08', total: 525 }, { day: '2026-12-09', total: 525 }])).toBe(false);
  });

  test('two days that differ do', () => {
    expect(hasTrend([{ day: '2026-12-08', total: 525 }, { day: '2026-12-09', total: 1050 }])).toBe(true);
  });

  test('nothing at all has none', () => {
    expect(hasTrend([])).toBe(false);
  });
});
