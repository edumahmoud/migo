import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { refundWindowCutoffIso } from '@/lib/finance/refund-window';
import { netShareAfterRefunds } from '@/lib/finance/payout-netting';

/**
 * GET /api/admin/teachers/[id]
 *
 * Returns detailed info for a single teacher:
 *   - Account info (id, name, email, phone, account_status, created_at)
 *   - Payout methods (masked — no encrypted details exposed)
 *   - Financial summary (total revenue, settled, pending from financial_ledger)
 *   - Recent financial transactions (paginated, last 10)
 *
 * Authorization: requireAdmin.
 * Sensitive data masking: payout method details_encrypted is NEVER returned.
 *   Only `details_masked` (last4 + card_brand / wallet_number / etc.) is returned.
 */
interface RouteContext { params: Promise<{ id: string }> }

export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: teacherId } = await ctx.params;

  // 1. Fetch teacher account info (v112: include commission_rate)
  const { data: teacher, error: teacherErr } = await supabaseServer
    .from('users')
    .select('id, name, email, phone, account_status, created_at, commission_rate')
    .eq('id', teacherId)
    .eq('role', 'teacher')
    .maybeSingle();

  if (teacherErr || !teacher) {
    return NextResponse.json(
      { success: false, error: 'المعلم غير موجود' },
      { status: 404 },
    );
  }

  // 2. Fetch payout methods (masked only — NEVER expose encrypted details)
  //    Only show ACTIVE methods to the admin (disabled methods are not
  //    usable for transfers — no need to clutter the admin view).
  const { data: payoutMethods } = await supabaseServer
    .from('teacher_payout_methods')
    .select('id, method_type, display_label, details_masked, is_active, is_default, verified_at, verified_by, created_at, updated_at')
    .eq('teacher_id', teacherId)
    .eq('is_active', true)  // Only active methods
    .order('created_at', { ascending: false });

  // 3. Fetch financial summary from financial_ledger
  const { data: ledgerSummary } = await supabaseServer
    .from('financial_ledger')
    .select('id, teacher_share, gross_amount, status, currency, created_at')
    .eq('teacher_id', teacherId);

  // What was actually sent is the payout record: a settled sale that is refunded
  // loses the 'settled' status. Partial refunds take part of the share back too.
  const [{ data: payoutsSummary }, { data: refundsSummary }] = await Promise.all([
    supabaseServer.from('teacher_payouts').select('amount').eq('teacher_id', teacherId).eq('status', 'completed'),
    supabaseServer.from('refunds').select('ledger_id, amount').eq('teacher_id', teacherId).eq('status', 'completed'),
  ]);
  const refundsByLedger = new Map<string, number[]>();
  for (const r of (refundsSummary ?? []) as Array<{ ledger_id: string; amount: number | string }>) {
    const list = refundsByLedger.get(r.ledger_id) ?? [];
    list.push(Number(r.amount));
    refundsByLedger.set(r.ledger_id, list);
  }

  // Same hold window the settle routes apply, so "available" here equals what
  // a settle would actually pick up.
  const cutoffMs = Date.parse(await refundWindowCutoffIso());

  // Aggregate the summary
  const summary = {
    total_revenue: 0,
    total_settled: 0,
    total_pending: 0,
    total_available: 0,
    total_held: 0,
    transaction_count: 0,
    currency: 'EGP',
  };

  for (const row of (ledgerSummary ?? []) as Array<{ id: string; teacher_share: number; gross_amount: number; status: string; currency: string; created_at: string }>) {
    const onRow = refundsByLedger.get(row.id);
    const share = onRow && onRow.length > 0
      ? netShareAfterRefunds(Number(row.teacher_share), Number(row.gross_amount), onRow)
      : Number(row.teacher_share);
    summary.total_revenue += share;
    if (row.status === 'paid') {
      summary.total_pending += Number(row.teacher_share);
      if (Date.parse(row.created_at) <= cutoffMs) summary.total_available += share;
      else summary.total_held += share;
    }
    summary.transaction_count++;
    summary.currency = row.currency;
  }

  summary.total_settled = Number(
    ((payoutsSummary ?? []) as Array<{ amount: number | string }>).reduce((sum, p) => sum + Number(p.amount), 0).toFixed(2),
  );
  summary.total_revenue = Number(summary.total_revenue.toFixed(2));
  summary.total_settled = Number(summary.total_settled.toFixed(2));
  summary.total_pending = Number(summary.total_pending.toFixed(2));
  summary.total_available = Number(summary.total_available.toFixed(2));
  summary.total_held = Number(summary.total_held.toFixed(2));

  // 4. Fetch recent financial transactions (last 10)
  const { data: recentTransactions } = await supabaseServer
    .from('financial_ledger')
    .select('id, payment_id, order_id, student_id, subject_id, gross_amount, platform_share, teacher_share, commission_rate, status, currency, created_at')
    .eq('teacher_id', teacherId)
    .order('created_at', { ascending: false })
    .limit(10);

  // 5. Fetch subject count + student count.
  //    Student count is sourced from subject_students (status='approved')
  //    joined to subjects.teacher_id, NOT from financial_ledger. The
  //    previous implementation counted only students with paid orders,
  //    which returned 0 for teachers with approved-but-unpaid enrollments.
  const { data: teacherSubjects, count: subjectCount } = await supabaseServer
    .from('subjects')
    .select('id', { count: 'exact' })
    .eq('teacher_id', teacherId);

  const subjectIds = ((teacherSubjects ?? []) as Array<{ id: string }>).map((s) => s.id);

  let studentCount = 0;
  if (subjectIds.length > 0) {
    // Count UNIQUE student_id values across the teacher's subjects
    // (a student enrolled in two of the teacher's subjects counts once).
    const { data: enrollments } = await supabaseServer
      .from('subject_students')
      .select('student_id')
      .in('subject_id', subjectIds)
      .eq('status', 'approved');

    const uniqueStudentIds = new Set<string>();
    for (const e of (enrollments ?? []) as Array<{ student_id: string }>) {
      uniqueStudentIds.add(e.student_id);
    }
    studentCount = uniqueStudentIds.size;
  }

  return NextResponse.json({
    success: true,
    teacher: {
      ...teacher as Record<string, unknown>,
      subject_count: subjectCount ?? 0,
      student_count: studentCount ?? 0,
    },
    payout_methods: (payoutMethods ?? []).map((pm) => ({
      ...pm as Record<string, unknown>,
      // details_encrypted is NEVER selected (not in the query above).
      // details_masked is safe (last4, card_brand, wallet_number, etc.)
    })),
    financial_summary: summary,
    recent_transactions: recentTransactions ?? [],
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
