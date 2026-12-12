import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import {
  computeGoalBreakdown,
  computeMonthProgress,
  computeSalesRhythm,
  computeYearProgress,
  type GoalAverages,
  type GoalMode,
} from '@/lib/goals/compute';

/**
 * GET  /api/admin/goals — the monthly goal, the measured averages behind it,
 *      and this month's progress.
 * PUT  /api/admin/goals — set the goal (mode + target).
 *
 * Every average comes from real rows. When a denominator is zero there is
 * nothing to average, and the field comes back null so the screen says
 * «مش متاح» instead of showing a made-up number.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthStartIso = monthStart.toISOString();
  const yearStart = new Date(now.getFullYear(), 0, 1);
  const yearStartIso = yearStart.toISOString();

  // 1. Goal settings
  let mode: GoalMode = 'revenue';
  let targetRevenue: number | null = null;
  let targetStudents: number | null = null;
  let targetYearlyRevenue: number | null = null;
  let targetYearlyStudents: number | null = null;
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('goal_mode, goal_monthly_revenue, goal_monthly_students, goal_yearly_revenue, goal_yearly_students')
      .limit(1)
      .maybeSingle();
    const row = data as {
      goal_mode?: string | null;
      goal_monthly_revenue?: number | string | null;
      goal_monthly_students?: number | string | null;
      goal_yearly_revenue?: number | string | null;
      goal_yearly_students?: number | string | null;
    } | null;
    mode = row?.goal_mode === 'students' ? 'students' : 'revenue';
    targetRevenue = row?.goal_monthly_revenue != null ? Number(row.goal_monthly_revenue) : null;
    targetStudents = row?.goal_monthly_students != null ? Number(row.goal_monthly_students) : null;
    targetYearlyRevenue = row?.goal_yearly_revenue != null ? Number(row.goal_yearly_revenue) : null;
    targetYearlyStudents = row?.goal_yearly_students != null ? Number(row.goal_yearly_students) : null;
  } catch {
    // Keep the defaults; the screen will show «مش متاح» for the goal itself.
  }

  // 2. Measured averages, all from the financial ledger: it carries the
  //    student, the teacher, the gross amount and the platform share of every
  //    sale, so each average is measured from the same rows the finance screen
  //    reconciles.
  const ledgerRes = await supabaseServer
    .from('financial_ledger')
    .select('platform_share, gross_amount, teacher_id, student_id, created_at')
    .not('platform_share', 'is', null);

  const ledger = (ledgerRes.data ?? []) as Array<{
    platform_share: number | string | null;
    gross_amount: number | string | null;
    teacher_id: string | null;
    student_id: string | null;
    created_at: string;
  }>;

  const platformPerSale = ledger.length
    ? Math.round((ledger.reduce((s, r) => s + Number(r.platform_share ?? 0), 0) / ledger.length) * 100) / 100
    : null;

  const coursePrice = ledger.length
    ? Math.round((ledger.reduce((s, r) => s + Number(r.gross_amount ?? 0), 0) / ledger.length) * 100) / 100
    : null;

  const studentsWithSales = new Set(ledger.map((r) => r.student_id).filter(Boolean) as string[]);
  const coursesPerStudent = studentsWithSales.size > 0
    ? Math.round((ledger.length / studentsWithSales.size) * 1000) / 1000
    : null;

  // Students per teacher: distinct students per teacher, averaged over the
  // teachers who actually carry students.
  const perTeacher = new Map<string, Set<string>>();
  for (const r of ledger) {
    if (!r.teacher_id || !r.student_id) continue;
    const set = perTeacher.get(r.teacher_id) ?? new Set<string>();
    set.add(r.student_id);
    perTeacher.set(r.teacher_id, set);
  }
  const studentsPerTeacher = perTeacher.size
    ? Math.round((Array.from(perTeacher.values()).reduce((s, set) => s + set.size, 0) / perTeacher.size) * 100) / 100
    : null;

  const averages: GoalAverages = { platformPerSale, coursesPerStudent, studentsPerTeacher, coursePrice };

  // 3. This month so far
  const monthRows = ledger.filter((r) => r.created_at >= monthStartIso);
  const monthRevenue = Math.round(monthRows.reduce((s, r) => s + Number(r.platform_share ?? 0), 0) * 100) / 100;
  const monthSales = monthRows.length;
  const monthNewStudents = new Set(monthRows.map((r) => r.student_id).filter(Boolean) as string[]).size;

  // 4. This year so far (same rows, wider window)
  const yearRows = ledger.filter((r) => r.created_at >= yearStartIso);
  const yearRevenue = Math.round(yearRows.reduce((s, r) => s + Number(r.platform_share ?? 0), 0) * 100) / 100;
  const yearSales = yearRows.length;
  const yearNewStudents = new Set(yearRows.map((r) => r.student_id).filter(Boolean) as string[]).size;

  const target = mode === 'students' ? (targetStudents ?? 0) : (targetRevenue ?? 0);
  const achieved = mode === 'students' ? monthNewStudents : monthRevenue;

  const yearlyTarget = mode === 'students' ? (targetYearlyStudents ?? 0) : (targetYearlyRevenue ?? 0);
  const yearlyAchieved = mode === 'students' ? yearNewStudents : yearRevenue;

  return NextResponse.json({
    success: true,
    mode,
    target_revenue: targetRevenue,
    target_students: targetStudents,
    target_yearly_revenue: targetYearlyRevenue,
    target_yearly_students: targetYearlyStudents,
    averages,
    // How many sales the averages are measured on. A handful of sales makes the
    // students/teachers figures a scenario, not a forecast.
    sample_size: ledger.length,
    breakdown: computeGoalBreakdown(mode, target, averages),
    remaining_breakdown: computeGoalBreakdown(mode, Math.max(target - achieved, 0), averages),
    progress: computeMonthProgress(target, achieved, now),
    yearly_breakdown: computeGoalBreakdown(mode, yearlyTarget, averages),
    yearly_remaining_breakdown: computeGoalBreakdown(mode, Math.max(yearlyTarget - yearlyAchieved, 0), averages),
    yearly_progress: computeYearProgress(yearlyTarget, yearlyAchieved, now),
    this_month: { revenue: monthRevenue, sales: monthSales, new_students: monthNewStudents },
    this_year: { revenue: yearRevenue, sales: yearSales, new_students: yearNewStudents },
    // How sales actually landed — a description of the past, never a daily quota.
    rhythm: {
      month: computeSalesRhythm(monthRows.map((r) => new Date(r.created_at)), now, 'month'),
      year: computeSalesRhythm(yearRows.map((r) => new Date(r.created_at)), now, 'year'),
    },
  });
}

export async function PUT(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const payload = (body ?? {}) as {
    mode?: unknown;
    revenue?: unknown;
    students?: unknown;
    yearly_revenue?: unknown;
    yearly_students?: unknown;
  };
  const mode: GoalMode = payload.mode === 'students' ? 'students' : 'revenue';

  const toNumber = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
  };
  const revenue = toNumber(payload.revenue);
  const students = toNumber(payload.students);
  const yearlyRevenue = toNumber(payload.yearly_revenue);
  const yearlyStudents = toNumber(payload.yearly_students);
  if (Number.isNaN(revenue) || Number.isNaN(students) || Number.isNaN(yearlyRevenue) || Number.isNaN(yearlyStudents)) {
    return NextResponse.json({ success: false, error: 'قيمة غير صالحة' }, { status: 400 });
  }

  try {
    const { error } = await supabaseServer
      .from('institution_settings')
      .update({
        goal_mode: mode,
        goal_monthly_revenue: revenue,
        goal_monthly_students: students === null ? null : Math.round(students),
        goal_yearly_revenue: yearlyRevenue,
        goal_yearly_students: yearlyStudents === null ? null : Math.round(yearlyStudents),
        updated_at: new Date().toISOString(),
      })
      .not('id', 'is', null);
    if (error) {
      return NextResponse.json({ success: false, error: 'تعذر حفظ الهدف', details: error.message }, { status: 500 });
    }
  } catch (err) {
    return NextResponse.json(
      { success: false, error: 'تعذر حفظ الهدف', details: err instanceof Error ? err.message : 'unknown' },
      { status: 500 },
    );
  }

  return NextResponse.json({ success: true, mode });
}
