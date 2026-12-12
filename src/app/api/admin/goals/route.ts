import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { computeGoalBreakdown, computeMonthProgress, type GoalAverages, type GoalMode } from '@/lib/goals/compute';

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

  // 1. Goal settings
  let mode: GoalMode = 'revenue';
  let targetRevenue: number | null = null;
  let targetStudents: number | null = null;
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('goal_mode, goal_monthly_revenue, goal_monthly_students')
      .limit(1)
      .maybeSingle();
    const row = data as {
      goal_mode?: string | null;
      goal_monthly_revenue?: number | string | null;
      goal_monthly_students?: number | string | null;
    } | null;
    mode = row?.goal_mode === 'students' ? 'students' : 'revenue';
    targetRevenue = row?.goal_monthly_revenue != null ? Number(row.goal_monthly_revenue) : null;
    targetStudents = row?.goal_monthly_students != null ? Number(row.goal_monthly_students) : null;
  } catch {
    // Keep the defaults; the screen will show «مش متاح» for the goal itself.
  }

  // 2. Measured averages, each with its own denominator.
  const [ledgerRes, ordersRes, teachersRes] = await Promise.all([
    supabaseServer
      .from('financial_ledger')
      .select('platform_share, gross_amount')
      .not('platform_share', 'is', null),
    supabaseServer
      .from('orders')
      .select('student_id, teacher_id, gross_amount, status')
      .eq('status', 'paid'),
    supabaseServer.from('users').select('id').eq('role', 'teacher'),
  ]);

  const ledger = (ledgerRes.data ?? []) as Array<{ platform_share: number | string | null; gross_amount: number | string | null }>;
  const orders = (ordersRes.data ?? []) as Array<{ student_id: string | null; teacher_id: string | null; gross_amount: number | string | null }>;
  const teacherIds = new Set(((teachersRes.data ?? []) as Array<{ id: string }>).map((t) => t.id));

  const platformPerSale = ledger.length
    ? Math.round((ledger.reduce((s, r) => s + Number(r.platform_share ?? 0), 0) / ledger.length) * 100) / 100
    : null;

  const paidOrders = orders.filter((o) => o.student_id);
  const distinctStudents = new Set(paidOrders.map((o) => o.student_id as string)).size;
  const coursesPerStudent = distinctStudents > 0 ? Math.round((paidOrders.length / distinctStudents) * 1000) / 1000 : null;

  const coursePrice = paidOrders.length
    ? Math.round((paidOrders.reduce((s, o) => s + Number(o.gross_amount ?? 0), 0) / paidOrders.length) * 100) / 100
    : null;

  // Students per teacher: count distinct students per teacher, then average
  // over the teachers who actually carry students.
  const perTeacher = new Map<string, Set<string>>();
  for (const o of paidOrders) {
    if (!o.teacher_id || !teacherIds.has(o.teacher_id)) continue;
    const set = perTeacher.get(o.teacher_id) ?? new Set<string>();
    set.add(o.student_id as string);
    perTeacher.set(o.teacher_id, set);
  }
  const studentsPerTeacher = perTeacher.size
    ? Math.round((Array.from(perTeacher.values()).reduce((s, set) => s + set.size, 0) / perTeacher.size) * 100) / 100
    : null;

  const averages: GoalAverages = { platformPerSale, coursesPerStudent, studentsPerTeacher, coursePrice };

  // 3. This month so far
  const monthLedger = ledger.length
    ? ((await supabaseServer
        .from('financial_ledger')
        .select('platform_share, created_at, student_id')
        .gte('created_at', monthStartIso)) as { data: Array<{ platform_share: number | string | null; student_id: string | null }> | null }).data ?? []
    : [];
  const monthOrders = ((await supabaseServer
    .from('orders')
    .select('student_id, created_at')
    .eq('status', 'paid')
    .gte('created_at', monthStartIso)) as { data: Array<{ student_id: string | null }> | null }).data ?? [];

  const monthRevenue = Math.round(monthLedger.reduce((s, r) => s + Number(r.platform_share ?? 0), 0) * 100) / 100;
  const monthSales = monthLedger.length;
  const monthNewStudents = new Set(monthOrders.map((o) => o.student_id).filter(Boolean)).size;

  const target = mode === 'students' ? (targetStudents ?? 0) : (targetRevenue ?? 0);
  const achieved = mode === 'students' ? monthNewStudents : monthRevenue;

  return NextResponse.json({
    success: true,
    mode,
    target_revenue: targetRevenue,
    target_students: targetStudents,
    averages,
    breakdown: computeGoalBreakdown(mode, target, averages),
    progress: computeMonthProgress(target, achieved, now),
    this_month: { revenue: monthRevenue, sales: monthSales, new_students: monthNewStudents },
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
  const payload = (body ?? {}) as { mode?: unknown; revenue?: unknown; students?: unknown };
  const mode: GoalMode = payload.mode === 'students' ? 'students' : 'revenue';

  const toNumber = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
  };
  const revenue = toNumber(payload.revenue);
  const students = toNumber(payload.students);
  if (Number.isNaN(revenue) || Number.isNaN(students)) {
    return NextResponse.json({ success: false, error: 'قيمة غير صالحة' }, { status: 400 });
  }

  try {
    const { error } = await supabaseServer
      .from('institution_settings')
      .update({
        goal_mode: mode,
        goal_monthly_revenue: revenue,
        goal_monthly_students: students === null ? null : Math.round(students),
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
