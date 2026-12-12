import { describe, it, expect } from 'bun:test';
import { computeGoalBreakdown, computeMonthProgress, type GoalAverages } from '../compute';

const avg: GoalAverages = { platformPerSale: 118.2, coursesPerStudent: 1.5, studentsPerTeacher: 20, coursePrice: 350 };

describe('goal breakdown — revenue mode', () => {
  it('turns 50,000 EGP into sales, students and teachers', () => {
    const b = computeGoalBreakdown('revenue', 50000, avg);
    expect(b.sales).toBe(424);          // 50000 / 118.2 = 423.01 → 424
    expect(b.students).toBe(283);       // 424 / 1.5 = 282.67 → 283
    expect(b.teachers).toBe(15);        // 283 / 20 = 14.15 → 15
    expect(b.expectedRevenue).toBe(148400);
  });

  it('says nothing it cannot measure', () => {
    const b = computeGoalBreakdown('revenue', 50000, { ...avg, platformPerSale: null });
    expect(b.sales).toBeNull();
    expect(b.students).toBeNull();
    expect(b.teachers).toBeNull();
    expect(b.expectedRevenue).toBeNull();
  });

  it('treats a zero average as unmeasurable, not as zero', () => {
    const b = computeGoalBreakdown('revenue', 1000, { ...avg, coursesPerStudent: 0 });
    expect(b.sales).toBe(9);
    expect(b.students).toBeNull();
    expect(b.teachers).toBeNull();
  });
});

describe('goal breakdown — students mode', () => {
  it('turns 300 students into sales and expected revenue', () => {
    const b = computeGoalBreakdown('students', 300, avg);
    expect(b.students).toBe(300);
    expect(b.sales).toBe(450);
    expect(b.teachers).toBe(15);
    expect(b.expectedRevenue).toBe(157500);
  });
});

describe('month progress', () => {
  it('counts the remaining days of the month, today included', () => {
    const p = computeMonthProgress(50000, 12000, new Date(2026, 11, 12));
    expect(p.percent).toBe(24);
    expect(p.remaining).toBe(38000);
    expect(p.daysLeft).toBe(20);        // 12..31
    expect(p.perDay).toBe(1900);
  });

  it('never goes negative once the target is beaten', () => {
    const p = computeMonthProgress(1000, 1500, new Date(2026, 11, 12));
    expect(p.remaining).toBe(0);
    expect(p.percent).toBe(100);
  });

  it('reports no target as no target', () => {
    const p = computeMonthProgress(0, 500, new Date(2026, 11, 12));
    expect(p.percent).toBe(0);
    expect(p.perDay).toBeNull();
  });
});
