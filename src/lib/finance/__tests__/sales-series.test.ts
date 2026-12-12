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
      { day: '2026-12-10', total: 0 },
      { day: '2026-12-11', total: 1050 },
    ]);
  });

  test('a day with no sale in the middle is a zero, not a skipped day', () => {
    const series = buildSalesSeries([row('2026-12-08T10:00:00Z', 800), row('2026-12-10T10:00:00Z', 600)]);
    expect(series.map((p) => p.day)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
    expect(series[1].total).toBe(0);
  });

  test('a range longer than the fill cap keeps only the days that have sales', () => {
    const series = buildSalesSeries([row('2026-01-01T10:00:00Z', 100), row('2026-12-01T10:00:00Z', 200)]);
    expect(series).toEqual([
      { day: '2026-01-01', total: 100 },
      { day: '2026-12-01', total: 200 },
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

  test('the drawn days and the filled gaps add up to the headline figure', () => {
    // The same six rows the production ledger holds: 800 on 12-08, 600 on
    // 12-10, 1750 on 12-11, nothing on 12-09.
    const rows = [
      row('2026-12-08T10:00:00Z', 400),
      row('2026-12-08T16:20:00Z', 400),
      row('2026-12-10T11:05:00Z', 600),
      row('2026-12-11T09:30:00Z', 600),
      row('2026-12-11T13:10:00Z', 575),
      row('2026-12-11T19:45:00Z', 575),
    ];
    const series = buildSalesSeries(rows);
    expect(series).toEqual([
      { day: '2026-12-08', total: 800 },
      { day: '2026-12-09', total: 0 },
      { day: '2026-12-10', total: 600 },
      { day: '2026-12-11', total: 1750 },
    ]);
    expect(series.reduce((a, p) => a + p.total, 0)).toBe(Number('3150.00'));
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
