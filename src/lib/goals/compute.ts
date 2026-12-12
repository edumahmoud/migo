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

export interface MonthProgress {
  achieved: number;
  target: number;
  percent: number;
  remaining: number;
  daysLeft: number;
  perDay: number | null;
}

/** Progress through the current calendar month (local time of the caller). */
export function computeMonthProgress(target: number, achieved: number, now: Date): MonthProgress {
  const year = now.getFullYear();
  const month = now.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const dayOfMonth = now.getDate();
  const daysLeft = Math.max(daysInMonth - dayOfMonth + 1, 1);
  const safeTarget = Number.isFinite(target) && target > 0 ? target : 0;
  const safeAchieved = Number.isFinite(achieved) ? Math.max(achieved, 0) : 0;
  const remaining = Math.max(safeTarget - safeAchieved, 0);
  return {
    achieved: safeAchieved,
    target: safeTarget,
    percent: safeTarget > 0 ? Math.min(Math.round((safeAchieved / safeTarget) * 1000) / 10, 100) : 0,
    remaining,
    daysLeft,
    perDay: safeTarget > 0 ? Math.round((remaining / daysLeft) * 100) / 100 : null,
  };
}
