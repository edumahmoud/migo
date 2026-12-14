import { describe, test, expect } from 'bun:test';
import { masteryOf, wilson, recencyWeight, bandOf, INSUFFICIENT, type Sitting } from '../adaptive-mastery';

const NOW = new Date('2026-12-14T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

const sitting = (days: number, right: number, wrong: number): Sitting => ({
  completedAt: daysAgo(days),
  answers: [
    ...Array.from({ length: right }, () => ({ isCorrect: true, at: daysAgo(days) })),
    ...Array.from({ length: wrong }, () => ({ isCorrect: false, at: daysAgo(days) })),
  ],
});

describe('mastery from stored answers', () => {
  test('nothing is claimed from a single sitting, however good it looks', () => {
    const m = masteryOf([sitting(1, 5, 0)], NOW);
    expect(m.status).toBe('insufficient');
    expect(m.mastery).toBeNull();
    expect(m.evidenceCount).toBe(5);
    expect(m.sittingCount).toBe(1);
  });

  test('nothing is claimed from two answers even across two sittings', () => {
    const m = masteryOf([sitting(1, 1, 0), sitting(2, 1, 0)], NOW);
    expect(m.status).toBe('insufficient');
    expect(m.evidenceCount).toBe(2);
  });

  test('three answers across two sittings are enough to measure', () => {
    const m = masteryOf([sitting(1, 2, 0), sitting(2, 1, 0)], NOW);
    expect(m.status).toBe('measured');
    expect(m.mastery).not.toBeNull();
    // Three out of three is still not 100% at a 95% bound.
    expect(m.mastery!).toBeLessThan(1);
    expect(m.mastery!).toBeGreaterThan(0.4);
  });

  test('the lower bound is what is reported, so a small perfect sample reads below a large one', () => {
    const small = masteryOf([sitting(1, 2, 0), sitting(2, 1, 0)], NOW);
    const large = masteryOf([sitting(1, 20, 0), sitting(2, 20, 0)], NOW);
    expect(large.mastery!).toBeGreaterThan(small.mastery!);
  });

  test('failing most questions lands in needs-work; secure needs a large, consistent record', () => {
    const weak = masteryOf([sitting(1, 0, 4), sitting(2, 1, 3)], NOW);
    expect(bandOf(weak)).toBe('needs-work');
    // 18 of 20 is 90% raw, but the 95% lower bound is about 70%, so it reads as developing, not secure.
    const good = masteryOf([sitting(1, 9, 1), sitting(2, 9, 1)], NOW);
    expect(bandOf(good)).toBe('developing');
    // A large, consistent record clears the bound.
    const strong = masteryOf([sitting(1, 29, 1), sitting(2, 29, 1)], NOW);
    expect(bandOf(strong)).toBe('secure');
  });

  test('a recent improvement counts for more than an old bad run', () => {
    const oldBad = [sitting(200, 0, 5), sitting(1, 5, 0)];
    const newGood = [sitting(1, 5, 0), sitting(2, 5, 0)];
    const withOld = masteryOf(oldBad, NOW);
    const withoutOld = masteryOf(newGood, NOW);
    // The old failure still counts, but far less than a fresh one would.
    expect(withOld.mastery!).toBeLessThan(withoutOld.mastery!);
    expect(withOld.mastery!).toBeGreaterThan(0.5);
  });

  test('an answer from a month ago counts half of one from today', () => {
    expect(recencyWeight(daysAgo(0), NOW)).toBeCloseTo(1, 5);
    expect(recencyWeight(daysAgo(30), NOW)).toBeCloseTo(0.5, 5);
    expect(recencyWeight(daysAgo(60), NOW)).toBeCloseTo(0.25, 5);
  });

  test('an empty history is insufficient, not zero', () => {
    expect(masteryOf([], NOW)).toEqual(INSUFFICIENT);
    expect(bandOf(INSUFFICIENT)).toBeNull();
  });

  test('the Wilson interval stays inside 0..1 and brackets the accuracy', () => {
    const { low, high } = wilson(3, 4);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeLessThanOrEqual(1);
    expect(low).toBeLessThan(0.75);
    expect(high).toBeGreaterThan(0.75);
    expect(wilson(0, 0)).toEqual({ low: 0, high: 1 });
  });
});
