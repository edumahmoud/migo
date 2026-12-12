import { describe, it, expect } from 'bun:test';
import { computeGoalBreakdown, computeMonthProgress, computePeriodProgress, computeSalesRhythm, type GoalAverages } from '../compute';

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
  });

  it('never goes negative once the target is beaten', () => {
    const p = computeMonthProgress(1000, 1500, new Date(2026, 11, 12));
    expect(p.remaining).toBe(0);
    expect(p.percent).toBe(100);
  });

  it('reports no target as no target', () => {
    const p = computeMonthProgress(0, 500, new Date(2026, 11, 12));
    expect(p.percent).toBe(0);
  });
});

describe('year progress', () => {
  it('counts the days left in the year, today included', () => {
    const p = computePeriodProgress(600000, 120000, new Date(2026, 11, 12), 'year');
    expect(p.percent).toBe(20);
    expect(p.remaining).toBe(480000);
    expect(p.daysLeft).toBe(20);       // 12..31 December
  });

  it('handles a mid-year date', () => {
    const p = computePeriodProgress(1000, 250, new Date(2026, 5, 15), 'year');
    expect(p.daysLeft).toBe(200);      // 15 Jun .. 31 Dec
    expect(p.remaining).toBe(750);
  });
});

describe('sales rhythm', () => {
  it('counts the days that actually had a sale, not a daily quota', () => {
    const now = new Date(2026, 11, 12);
    const dates = [
      new Date(2026, 11, 1), new Date(2026, 11, 1), new Date(2026, 11, 1),
      new Date(2026, 11, 2), new Date(2026, 11, 9),
    ];
    const r = computeSalesRhythm(dates, now, 'month');
    expect(r.sales).toBe(5);
    expect(r.activeDays).toBe(3);
    expect(r.elapsedDays).toBe(12);
    expect(r.thinData).toBe(false);
    expect(r.perWeek).toBe(2.9);
  });

  it('flags thin history instead of inventing a rhythm', () => {
    const r = computeSalesRhythm([new Date(2026, 11, 3)], new Date(2026, 11, 12), 'month');
    expect(r.thinData).toBe(true);
    expect(r.activeDays).toBe(1);
  });

  it('has no rhythm at all with no sales', () => {
    const r = computeSalesRhythm([], new Date(2026, 11, 12), 'month');
    expect(r.perWeek).toBeNull();
    expect(r.sales).toBe(0);
  });
});
