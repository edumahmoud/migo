import { describe, expect, test } from 'bun:test';
import { cumulativeByMonth } from './series';

const now = new Date();
const iso = (monthsAgo: number, day = 5) =>
  new Date(now.getFullYear(), now.getMonth() - monthsAgo, day).toISOString();

describe('cumulativeByMonth', () => {
  test('no dates means no series, so the card draws its quiet baseline', () => {
    expect(cumulativeByMonth([])).toEqual([]);
    expect(cumulativeByMonth([null, undefined])).toEqual([]);
  });

  test('the last point equals the number of rows the card counts', () => {
    const dates = [iso(11), iso(6), iso(6), iso(2), iso(0)];
    const series = cumulativeByMonth(dates);
    expect(series).toHaveLength(12);
    expect(series[series.length - 1]).toBe(dates.length);
  });

  test('the series only ever grows: a total cannot fall', () => {
    const series = cumulativeByMonth([iso(10), iso(4), iso(1), iso(0), iso(0)]);
    series.forEach((v, i) => {
      if (i > 0) expect(v).toBeGreaterThanOrEqual(series[i - 1]);
    });
  });

  test('dates older than the window are already counted at the first point', () => {
    const series = cumulativeByMonth([iso(30), iso(28), iso(0)]);
    expect(series[0]).toBe(2);
    expect(series[series.length - 1]).toBe(3);
  });

  test('a custom bucket count is honoured', () => {
    expect(cumulativeByMonth([iso(0)], 6)).toHaveLength(6);
  });
});
