/**
 * Turning a monthly goal into the numbers that produce it.
 *
 * Everything here is arithmetic over measured averages — the screen shows the
 * same working the admin sees. An average the platform cannot measure comes in
 * as null, and every result that depends on it is null too, so the screen can
 * say «مش متاح» instead of inventing a number.
 */

export interface GoalAverages {
  /** Average platform profit per sale, in EGP. */
  platformPerSale: number | null;
  /** Average number of courses a student buys. */
  coursesPerStudent: number | null;
  /** Average number of students a teacher carries. */
  studentsPerTeacher: number | null;
  /** Average course price, in EGP. */
  coursePrice: number | null;
}

export type GoalMode = 'revenue' | 'students';

export interface GoalBreakdown {
  target: number;
  sales: number | null;
  students: number | null;
  teachers: number | null;
  expectedRevenue: number | null;
}

const roundUp = (n: number): number => Math.ceil(n - 1e-9);

export function isUsableAverage(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

export function computeGoalBreakdown(mode: GoalMode, target: number, avg: GoalAverages): GoalBreakdown {
  if (!Number.isFinite(target) || target <= 0) {
    return { target: 0, sales: null, students: null, teachers: null, expectedRevenue: null };
  }

  if (mode === 'revenue') {
    const sales = isUsableAverage(avg.platformPerSale) ? roundUp(target / avg.platformPerSale) : null;
    const students = sales !== null && isUsableAverage(avg.coursesPerStudent) ? roundUp(sales / avg.coursesPerStudent) : null;
    const teachers = students !== null && isUsableAverage(avg.studentsPerTeacher) ? roundUp(students / avg.studentsPerTeacher) : null;
    const expectedRevenue = isUsableAverage(avg.coursePrice) && sales !== null ? Math.round(sales * avg.coursePrice * 100) / 100 : null;
    return { target, sales, students, teachers, expectedRevenue };
  }

  const students = roundUp(target);
  const sales = isUsableAverage(avg.coursesPerStudent) ? roundUp(students * avg.coursesPerStudent) : null;
  const teachers = isUsableAverage(avg.studentsPerTeacher) ? roundUp(students / avg.studentsPerTeacher) : null;
  const expectedRevenue = isUsableAverage(avg.coursePrice) && sales !== null ? Math.round(sales * avg.coursePrice * 100) / 100 : null;
  return { target: students, sales, students, teachers, expectedRevenue };
}

export interface PeriodProgress {
  achieved: number;
  target: number;
  percent: number;
  remaining: number;
  /** Days left in the period, today included. */
  daysLeft: number;
}

/** Kept for callers that only ever wanted the month. */
export type MonthProgress = PeriodProgress;

/**
 * Progress through a calendar period — the current month or the current year.
 * The period ends on its last day, so today still counts as a day to work with.
 */
export function computePeriodProgress(
  target: number,
  achieved: number,
  now: Date,
  period: 'month' | 'year',
): PeriodProgress {
  const year = now.getFullYear();
  const start = period === 'year' ? new Date(year, 0, 1) : new Date(year, now.getMonth(), 1);
  const endExclusive = period === 'year' ? new Date(year + 1, 0, 1) : new Date(year, now.getMonth() + 1, 1);
  const dayMs = 24 * 60 * 60 * 1000;
  const totalDays = Math.round((endExclusive.getTime() - start.getTime()) / dayMs);
  const elapsedDays = Math.round((now.getTime() - start.getTime()) / dayMs);
  const daysLeft = Math.max(totalDays - elapsedDays, 1);

  const safeTarget = Number.isFinite(target) && target > 0 ? target : 0;
  const safeAchieved = Number.isFinite(achieved) ? Math.max(achieved, 0) : 0;
  const remaining = Math.max(safeTarget - safeAchieved, 0);
  return {
    achieved: safeAchieved,
    target: safeTarget,
    percent: safeTarget > 0 ? Math.min(Math.round((safeAchieved / safeTarget) * 1000) / 10, 100) : 0,
    remaining,
    daysLeft,
  };
}

/** Progress through the current calendar month. */
export function computeMonthProgress(target: number, achieved: number, now: Date): PeriodProgress {
  return computePeriodProgress(target, achieved, now, 'month');
}

/** Progress through the current calendar year. */
export function computeYearProgress(target: number, achieved: number, now: Date): PeriodProgress {
  return computePeriodProgress(target, achieved, now, 'year');
}

/**
 * How sales actually landed across the period so far — a description of the
 * past, never a daily quota. Subscriptions are monthly, so a day-by-day
 * requirement would be misleading: the whole month can arrive in one day.
 */
export interface SalesRhythm {
  /** Days in the elapsed part of the period that had at least one sale. */
  activeDays: number;
  /** Days elapsed in the period, today included. */
  elapsedDays: number;
  /** Sales in the elapsed period. */
  sales: number;
  /** Average sales per week over the elapsed weeks. */
  perWeek: number | null;
  /** True when there is too little history to describe a rhythm. */
  thinData: boolean;
}

export function computeSalesRhythm(saleDates: Date[], now: Date, period: 'month' | 'year'): SalesRhythm {
  const start = period === 'year' ? new Date(now.getFullYear(), 0, 1) : new Date(now.getFullYear(), now.getMonth(), 1);
  const dayMs = 24 * 60 * 60 * 1000;
  // Today counts as an elapsed day: the first of the month is day 1, not 0.
  const elapsedDays = Math.max(Math.round((now.getTime() - start.getTime()) / dayMs) + 1, 1);
  const inPeriod = saleDates.filter((d) => d.getTime() >= start.getTime());
  const activeDays = new Set(inPeriod.map((d) => d.toDateString())).size;
  const weeks = Math.max(elapsedDays / 7, 1);
  return {
    activeDays,
    elapsedDays,
    sales: inPeriod.length,
    perWeek: inPeriod.length > 0 ? Math.round((inPeriod.length / weeks) * 10) / 10 : null,
    thinData: inPeriod.length < 5,
  };
}
