import { describe, expect, it } from 'bun:test';
import { compareValues, nextDir, sortRows } from '../sort';

describe('compareValues', () => {
  it('compares numbers numerically', () => {
    expect(compareValues(2, 10)).toBeLessThan(0);
    expect(compareValues(10, 2)).toBeGreaterThan(0);
  });
  it('compares numeric strings as numbers, not text', () => {
    expect(compareValues('300.00', '1000.00')).toBeLessThan(0);
  });
  it('compares Arabic labels with the Arabic locale', () => {
    expect(compareValues('أحمد', 'محمد')).toBeLessThan(0);
  });
  it('treats empty as no value and sorts it last', () => {
    expect(compareValues(null, 0)).toBeGreaterThan(0);
    expect(compareValues('', 'a')).toBeGreaterThan(0);
    expect(compareValues(null, undefined)).toBe(0);
  });
  it('0 and false are real values, not empty', () => {
    expect(compareValues(0, null)).toBeLessThan(0);
  });
});

describe('sortRows', () => {
  const rows = [
    { id: 'a', at: '2026-12-06', amount: 215 },
    { id: 'b', at: '2026-12-07', amount: 1000 },
    { id: 'c', at: null as string | null, amount: 0 },
  ];

  it('sorts dates both ways', () => {
    expect(sortRows(rows, { get: (r) => r.at, dir: 'asc' }).map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(sortRows(rows, { get: (r) => r.at, dir: 'desc' }).map((r) => r.id)).toEqual(['b', 'a', 'c']);
  });

  it('keeps an empty cell at the bottom in both directions', () => {
    expect(sortRows(rows, { get: (r) => r.at, dir: 'desc' }).at(-1)?.id).toBe('c');
  });

  it('sorts amounts numerically both ways', () => {
    expect(sortRows(rows, { get: (r) => r.amount, dir: 'asc' }).map((r) => r.amount)).toEqual([0, 215, 1000]);
    expect(sortRows(rows, { get: (r) => r.amount, dir: 'desc' }).map((r) => r.amount)).toEqual([1000, 215, 0]);
  });

  it('never mutates the input', () => {
    const copy = [...rows];
    sortRows(rows, { get: (r) => r.amount, dir: 'desc' });
    expect(rows).toEqual(copy);
  });

  it('is stable for equal values', () => {
    const same = [
      { id: 'x', n: 1 },
      { id: 'y', n: 1 },
      { id: 'z', n: 1 },
    ];
    expect(sortRows(same, { get: (r) => r.n, dir: 'desc' }).map((r) => r.id)).toEqual(['x', 'y', 'z']);
  });
});

describe('nextDir', () => {
  it('starts ascending and toggles', () => {
    expect(nextDir(null)).toBe('asc');
    expect(nextDir('asc')).toBe('desc');
    expect(nextDir('desc')).toBe('asc');
  });
});
