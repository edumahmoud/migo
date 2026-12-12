import { describe, expect, test } from 'bun:test';
import { buildSalesSeries, hasTrend, reconcilesWithTotal, seriesTotal } from '../sales-series';

const row = (created_at: string, subscription_total: number | null, gross_amount = 0) => ({
  created_at,
  subscription_total,
  gross_amount,
});

// The six rows the production ledger holds for the account under test:
// 800 on 08 Dec, 600 on 10 Dec, 1750 on 11 Dec, nothing on 09 Dec.
const PRODUCTION_SHAPE = [
  row('2026-12-08T10:00:00Z', 400),
  row('2026-12-08T16:20:00Z', 400),
  row('2026-12-10T11:05:00Z', 600),
  row('2026-12-11T09:30:00Z', 600),
  row('2026-12-11T13:10:00Z', 575),
  row('2026-12-11T19:45:00Z', 575),
];

describe('buildSalesSeries', () => {
  test('a short range is one point per day, oldest first, amounts summed inside the day', () => {
    const series = buildSalesSeries([
      row('2026-12-11T09:00:00Z', 525),
      row('2026-12-08T10:00:00Z', 525),
      row('2026-12-11T18:30:00Z', 525),
      row('2026-12-09T07:15:00Z', 525),
    ]);
    expect(series).toEqual([
      { day: '2026-12-08', total: 525, days: 1 },
      { day: '2026-12-09', total: 525, days: 1 },
      { day: '2026-12-10', total: 0, days: 1 },
      { day: '2026-12-11', total: 1050, days: 1 },
    ]);
  });

  test('a day with no sale in the middle is a zero, not a skipped day', () => {
    const series = buildSalesSeries([row('2026-12-08T10:00:00Z', 800), row('2026-12-10T10:00:00Z', 600)]);
    expect(series.map((p) => p.day)).toEqual(['2026-12-08', '2026-12-09', '2026-12-10']);
    expect(series[1].total).toBe(0);
  });

  test('a long range becomes equal-width buckets, so distant days are never drawn as neighbours', () => {
    // 201 days inclusive: one bucket per ceil(201/60) = 4 days, 51 buckets, all 4 days wide.
    const series = buildSalesSeries([row('2026-01-01T10:00:00Z', 100), row('2026-07-20T10:00:00Z', 200)]);
    expect(series.length).toBe(51);
    expect(series.every((p) => p.days === 4)).toBe(true);
    expect(series[0]).toEqual({ day: '2026-01-01', total: 100, days: 4 });
    expect(series.every((p, i) => (i === 0 ? true : p.day > series[i - 1].day))).toBe(true);
    expect(seriesTotal(series)).toBe(300);
  });

  test('no bucket is skipped: the points cover the whole range with no hole', () => {
    const series = buildSalesSeries([row('2026-01-01T10:00:00Z', 10), row('2026-06-30T10:00:00Z', 10)]);
    const gaps = series.slice(1).map((p, i) => {
      const prev = Date.parse(`${series[i].day}T00:00:00Z`);
      const next = Date.parse(`${p.day}T00:00:00Z`);
      return Math.round((next - prev) / 86_400_000);
    });
    expect(new Set(gaps)).toEqual(new Set([series[0].days]));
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
    expect(seriesTotal(series)).toBe(total);
    expect(total).toBe(3150);
  });

  test('the production-shaped six rows draw 800 / 0 / 600 / 1750 and add up to the headline', () => {
    const series = buildSalesSeries(PRODUCTION_SHAPE);
    expect(series).toEqual([
      { day: '2026-12-08', total: 800, days: 1 },
      { day: '2026-12-09', total: 0, days: 1 },
      { day: '2026-12-10', total: 600, days: 1 },
      { day: '2026-12-11', total: 1750, days: 1 },
    ]);
    expect(seriesTotal(series)).toBe(Number('3150.00'));
  });

  test('falls back to gross_amount when subscription_total is absent, like the card total', () => {
    const series = buildSalesSeries([row('2026-12-08T10:00:00Z', null, 300), row('2026-12-09T10:00:00Z', null, 200)]);
    expect(series.map((p) => p.total)).toEqual([300, 200]);
  });

  test('a refunded sale stays in the line, because the card total counts it too', () => {
    const rows = [
      { ...row('2026-12-08T10:00:00Z', 525), status: 'refunded' },
      { ...row('2026-12-09T10:00:00Z', 525), status: 'paid' },
    ];
    expect(seriesTotal(buildSalesSeries(rows))).toBe(1050);
  });

  test('rows without a usable date are skipped instead of landing on today', () => {
    const series = buildSalesSeries([
      row('', 525),
      { subscription_total: 525 },
      row('not-a-date', 525),
      row('2026-12-09T10:00:00Z', 525),
    ]);
    expect(series).toEqual([{ day: '2026-12-09', total: 525, days: 1 }]);
  });

  test('empty and missing input give an empty series', () => {
    expect(buildSalesSeries([])).toEqual([]);
    expect(buildSalesSeries(null)).toEqual([]);
    expect(buildSalesSeries(undefined)).toEqual([]);
  });

  test('amounts keep two decimals without float drift', () => {
    const series = buildSalesSeries([row('2026-12-08T10:00:00Z', 0.1), row('2026-12-08T11:00:00Z', 0.2)]);
    expect(series).toEqual([{ day: '2026-12-08', total: 0.3, days: 1 }]);
  });
});

describe('reconcilesWithTotal', () => {
  test('true when the drawn points add up to the card figure', () => {
    expect(reconcilesWithTotal(buildSalesSeries(PRODUCTION_SHAPE), '3150.00')).toBe(true);
    expect(reconcilesWithTotal(buildSalesSeries(PRODUCTION_SHAPE), 3150)).toBe(true);
  });

  test('false when a row was dropped for its date, so the line would understate the total', () => {
    const withBadRow = [...PRODUCTION_SHAPE, row('', 525)];
    const series = buildSalesSeries(withBadRow);
    expect(seriesTotal(series)).toBe(3150);
    expect(reconcilesWithTotal(series, '3675.00')).toBe(false);
  });

  test('false when the server summed a field the client never received', () => {
    const series = buildSalesSeries([row('2026-12-08T10:00:00Z', 525), row('2026-12-09T10:00:00Z', 525)]);
    expect(reconcilesWithTotal(series, '1100.00')).toBe(false);
  });

  test('false for an empty series or an unusable total', () => {
    expect(reconcilesWithTotal([], '3150.00')).toBe(false);
    expect(reconcilesWithTotal(buildSalesSeries(PRODUCTION_SHAPE), null)).toBe(false);
    expect(reconcilesWithTotal(buildSalesSeries(PRODUCTION_SHAPE), 'not-a-number')).toBe(false);
  });
});

describe('hasTrend', () => {
  test('a single point has no trend to draw', () => {
    expect(hasTrend([{ day: '2026-12-08', total: 3150, days: 1 }])).toBe(false);
  });

  test('a flat run has no trend to draw', () => {
    expect(hasTrend([{ day: '2026-12-08', total: 525, days: 1 }, { day: '2026-12-09', total: 525, days: 1 }])).toBe(false);
  });

  test('two points that differ do', () => {
    expect(hasTrend([{ day: '2026-12-08', total: 525, days: 1 }, { day: '2026-12-09', total: 1050, days: 1 }])).toBe(true);
  });

  test('nothing at all has none', () => {
    expect(hasTrend([])).toBe(false);
  });
});
