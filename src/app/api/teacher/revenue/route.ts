import { paymobTransactionIdFromReference } from '@/lib/payment/utils';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { loadTeacherStatement } from '@/lib/finance/teacher-statement-service';
import { fetchOnTopGatewayFees, splitLedgerRowForDisplay } from '@/lib/finance/on-top-fees';

/**
 * GET /api/teacher/revenue
 *
 * Phase 10 — Teacher Financial Dashboard data source.
 *
 * Reads financial data ONLY from `financial_ledger` (snapshotted values).
 * Never recomputes from orders/payments. The teacher_id comes from the
 * server-side authenticated session (auth.user.id) — NOT from the frontend.
 * A teacher cannot view another teacher's revenue.
 *
 * Query params (all optional, all server-side validated):
 *   - date_from  ISO date (YYYY-MM-DD) — filter created_at >= date_from
 *   - date_to    ISO date (YYYY-MM-DD) — filter created_at <= date_to (end of day)
 *   - subject_id UUID — filter by snapshot subject_id
 *   - status     one of: paid | refunded | reversed | settled | pending | failed
 *
 * Returns:
 *   - summary: total_gross, total_teacher_share, total_platform_share,
 *              total_gateway_fee, transaction_count + status breakdowns
 *   - transactions: per-record details (date, student name, course name,
 *                    amounts, gateway_fee, status)
 *   - subjects: list of distinct subjects owned by this teacher (for filter dropdown)
 *
 * FIX: Replaced PostgREST nested joins (which require FK constraints that
 * intentionally don't exist on financial_ledger snapshot columns) with
 * batch lookups using .in('id', ids). This avoids the FK dependency while
 * preserving the same response shape.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireTeacher(request);
  if (!authResult.success) return authErrorResponse(authResult);

  // ── Server-side source of truth for teacher_id ──
  // NEVER accept teacher_id from query params, body, or headers.
  const teacherId = authResult.user.id;

  // ── Parse + validate filters (defense in depth) ──
  const url = new URL(request.url);
  const dateFrom = url.searchParams.get('date_from');
  const dateTo = url.searchParams.get('date_to');
  const subjectId = url.searchParams.get('subject_id');
  const status = url.searchParams.get('status');

  // Validate date format (YYYY-MM-DD) — reject anything else.
  const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (dateFrom && !dateRegex.test(dateFrom)) {
    return NextResponse.json(
      { success: false, error: 'صيغة date_from غير صحيحة. استخدم YYYY-MM-DD' },
      { status: 400 }
    );
  }
  if (dateTo && !dateRegex.test(dateTo)) {
    return NextResponse.json(
      { success: false, error: 'صيغة date_to غير صحيحة. استخدم YYYY-MM-DD' },
      { status: 400 }
    );
  }
  // Validate UUID if provided
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (subjectId && !uuidRegex.test(subjectId)) {
    return NextResponse.json(
      { success: false, error: 'subject_id غير صالح' },
      { status: 400 }
    );
  }
  // Validate status against DB CHECK constraint
  const ALLOWED_STATUSES = ['paid', 'refunded', 'reversed', 'settled', 'pending', 'failed'];
  if (status && !ALLOWED_STATUSES.includes(status)) {
    return NextResponse.json(
      { success: false, error: `status غير صالح. القيم المسموحة: ${ALLOWED_STATUSES.join(', ')}` },
      { status: 400 }
    );
  }

  // ── Build query against financial_ledger (no nested joins) ──
  let query = supabaseServer
    .from('financial_ledger')
    .select(
      `
      id, order_id, student_id, subject_id, teacher_id,
      gateway_id, currency,
      gross_amount, subscription_total, platform_share, teacher_share, gateway_fee, net_amount,
      commission_rate, status, created_at, gateway_fee_mode, provider_payment_id
      `
    )
    .eq('teacher_id', teacherId); // CRITICAL — server-side enforced scope

  // Date range filters
  if (dateFrom) {
    query = query.gte('created_at', `${dateFrom}T00:00:00Z`);
  }
  if (dateTo) {
    query = query.lte('created_at', `${dateTo}T23:59:59Z`);
  }
  if (subjectId) {
    query = query.eq('subject_id', subjectId);
  }
  if (status) {
    query = query.eq('status', status);
  }

  const { data: ledger, error } = await query
    .order('created_at', { ascending: false })
    .limit(1000);

  if (error) {
    console.error('[teacher/revenue] ledger query error:', error.message);
    return NextResponse.json(
      { success: false, error: 'فشل في قراءة سجل المعاملات' },
      { status: 500 }
    );
  }

  const rows = (ledger ?? []) as any[];

  // ── Refunds in the same window (display only) ──
  // The cards sum every ledger row, so a refunded sale keeps counting as
  // earnings. This is the other half of the picture: what came back, and the
  // net that remains. Read-only — payouts still read ledger status paid/settled.
  let refundQuery = supabaseServer
    .from('refunds')
    .select('amount, teacher_part, status, created_at, ledger_id')
    .eq('teacher_id', teacherId)
    .eq('status', 'completed');
  if (dateFrom) refundQuery = refundQuery.gte('created_at', `${dateFrom}T00:00:00Z`);
  if (dateTo) refundQuery = refundQuery.lte('created_at', `${dateTo}T23:59:59Z`);
  if (subjectId) refundQuery = refundQuery.eq('subject_id', subjectId);
  const { data: refundRowsRaw, error: refundErr } = await refundQuery.limit(5000);
  if (refundErr) console.warn('[teacher/revenue] refunds query failed:', refundErr.message);
  const refundRows = (refundRowsRaw ?? []) as Array<{ amount: number | null; teacher_part: number | null; ledger_id: string | null }>;

  // The gateway-fee part of what the teacher gives back: teacher_part minus the
  // teacher's share of the refunded amount (pro rata). 0 when the platform bears it.
  let refundFeeCents = 0;
  const refundLedgerIds = [...new Set(refundRows.map((r) => r.ledger_id).filter(Boolean))] as string[];
  if (refundLedgerIds.length > 0) {
    const { data: refLedger } = await supabaseServer
      .from('financial_ledger')
      .select('id, gross_amount, teacher_share')
      .in('id', refundLedgerIds);
    const byId = new Map<string, { gross_amount: number; teacher_share: number }>();
    for (const l of (refLedger ?? []) as any[]) byId.set(l.id, l);
    for (const r of refundRows) {
      const l = r.ledger_id ? byId.get(r.ledger_id) : undefined;
      if (!l || !(Number(l.gross_amount) > 0)) continue;
      const shareC = Math.round(Number(l.teacher_share) * (Number(r.amount ?? 0) / Number(l.gross_amount)) * 100);
      const partC = Math.round(Number(r.teacher_part ?? 0) * 100);
      refundFeeCents += Math.max(0, partC - shareC);
    }
  }

  // Balances come from the same statement the statement card shows, so the cards
  // and the statement cannot disagree. Account-wide, not affected by the filters.
  let closingBalance = 0, availableBalance = 0, heldBalance = 0;
  try {
    const month = new Date().toISOString().slice(0, 7);
    const { statement } = await loadTeacherStatement(teacherId, month);
    if (statement) {
      closingBalance = statement.totals.closing;
      availableBalance = Math.max(0, statement.totals.payable);
      heldBalance = statement.totals.heldNet;
    }
  } catch (e) {
    console.warn('[teacher/revenue] balances failed:', e);
  }

  // ── Batch lookup: collect unique IDs from ledger rows ──
  const studentIds = [...new Set(rows.map((r) => r.student_id).filter(Boolean))] as string[];
  const subjectIdsForLookup = [...new Set(rows.map((r) => r.subject_id).filter(Boolean))] as string[];

  // ── Batch query users for student names ──
  const studentNameMap = new Map<string, string>();
  if (studentIds.length > 0) {
    const { data: students, error: studentsErr } = await supabaseServer
      .from('users')
      .select('id, name')
      .in('id', studentIds);
    if (!studentsErr && students) {
      for (const s of students as any[]) {
        studentNameMap.set(s.id, s.name ?? '—');
      }
    }
  }

  // ── Batch query subjects for names ──
  const subjectNameMap = new Map<string, string>();
  if (subjectIdsForLookup.length > 0) {
    const { data: subjects, error: subjectsErr } = await supabaseServer
      .from('subjects')
      .select('id, name')
      .in('id', subjectIdsForLookup);
    if (!subjectsErr && subjects) {
      for (const s of subjects as any[]) {
        subjectNameMap.set(s.id, s.name ?? '—');
      }
    }
  }

  // ── Batch lookup orders.provider_order_ref — used as the generic
  // "payment_order_id" (gateway-agnostic). For Paymob, this stores
  // the numeric Paymob Order ID after payment initiation. For future
  // gateways (Fawry, etc.), it stores that gateway's Order ID.
  // The UI filters out internal placeholders before displaying. ──
  const orderIdsForLookup = [...new Set(rows.map((r) => r.order_id).filter(Boolean))] as string[];
  const paymentOrderIdMap = new Map<string, string>();
  if (orderIdsForLookup.length > 0) {
    const { data: ordersData, error: ordersLookupErr } = await supabaseServer
      .from('orders')
      .select('id, provider_order_ref')
      .in('id', orderIdsForLookup);
    if (!ordersLookupErr && ordersData) {
      for (const o of ordersData as any[]) {
        if (o.provider_order_ref) {
          paymentOrderIdMap.set(o.id, o.provider_order_ref);
        }
      }
    }
  }

  // ── Compute summary from rows only (no recomputing from orders) ──
  // Use cents (piasters) to avoid floating-point summation drift.
  const sumCents = (selector: (r: any) => number | null | undefined): number =>
    rows.reduce(
      (acc, r) => acc + Math.round((Number(selector(r) ?? 0)) * 100),
      0
    );

  // ── v110: Count active subscriptions for this teacher's subjects ──
  // Active = subject_students.status = 'approved' AND (current_period_end IS NULL
  // OR current_period_end > now()).
  // This is shown on the teacher dashboard as "الاشتراكات النشطة".
  let activeSubscriptions = 0;
  let freeSubscriptions = 0;
  try {
    // First, get ALL the teacher's subject IDs (not just ones with transactions)
    const { data: teacherSubjects, error: subjectsErr2 } = await supabaseServer
      .from('subjects')
      .select('id')
      .eq('teacher_id', teacherId);
    if (!subjectsErr2 && teacherSubjects && teacherSubjects.length > 0) {
      const allSubjectIds = (teacherSubjects as any[]).map((s) => s.id);
      const { count, error: countErr } = await supabaseServer
        .from('subject_students')
        .select('id', { count: 'exact', head: true })
        .in('subject_id', allSubjectIds)
        .eq('status', 'approved')
        // Active = no expiry OR expiry in the future
        .or('current_period_end.is.null,current_period_end.gt.' + new Date().toISOString());
      if (!countErr && count !== null) {
        activeSubscriptions = count;
      }
      // Free-plan subscriptions (monthly_price = 0), only while the period runs.
      const { count: freeCount, error: freeErr } = await supabaseServer
        .from('subject_students')
        .select('id', { count: 'exact', head: true })
        .in('subject_id', allSubjectIds)
        .eq('status', 'approved')
        .eq('monthly_price', 0)
        .or('current_period_end.is.null,current_period_end.gt.' + new Date().toISOString());
      if (!freeErr && freeCount !== null) {
        freeSubscriptions = freeCount;
      }
    }
  } catch (activeErr) {
    // Non-fatal — don't fail the entire revenue call if this count fails
    console.warn('[teacher/revenue] active subscriptions count failed:', activeErr);
  }

  // ── v110: Count unique students from ledger rows (for "عدد الطلاب" card) ──
  const uniqueStudentIds = new Set<string>();
  for (const r of rows) {
    if (r.student_id) uniqueStudentIds.add(r.student_id as string);
  }
  const uniqueStudents = uniqueStudentIds.size;

  // Display derivation (v217): on-top gateway fees are stored inside
  // platform_share (v209); move them out so the gateway-fee column shows them
  // and the platform share keeps only the commission.
  const onTopMap = await fetchOnTopGatewayFees(rows.map((r: any) => r.order_id));
  let onTopTotal = 0;
  for (const v of onTopMap.values()) onTopTotal += v;

  const summary = {
    // v110: total_gross now = sum(subscription_total) — the BASE course
    // price × number of subscriptions, WITHOUT additional fees (platform
    // commission, tax, gateway fee). This matches the user's request:
    // "اجمالي الايرادات = اجمالي عدد اشتراكات * سعر المقرر بدون النسب الاضافية"
    // Falls back to gross_amount for pre-v88 rows (subscription_total is
    // NOT NULL + backfilled, so this should never trigger, but just in case).
    total_gross: sumCents((r) => r.subscription_total ?? r.gross_amount) / 100,
    total_teacher_share: sumCents((r) => r.teacher_share) / 100,
    total_platform_share: sumCents((r) => r.platform_share) / 100 - onTopTotal,
    total_gateway_fee: sumCents((r) => r.gateway_fee) / 100 + onTopTotal,
    transaction_count: rows.length,
    active_subscriptions: activeSubscriptions,
    free_subscriptions: freeSubscriptions,
    unique_students: uniqueStudents,
    // v110: متوسط دخل الطالب = مستحقاتي ÷ عدد الطلاب
    // (renamed from avg_net_income — same formula, clearer label)
    avg_net_income: uniqueStudents > 0
      ? (sumCents((r) => r.teacher_share) / 100) / uniqueStudents
      : 0,
    // v110: متوسط قيمة العملية = مستحقاتي ÷ عدد العمليات الناجحة
    // "العمليات الناجحة" = paid + settled (money actually received).
    // refunded/reversed/pending/failed are NOT successful.
    successful_count: 0, // placeholder — computed below after status counts
    // v230: refunds + net (placeholders — computed below, after the rows are read)
    total_refunds: 0,
    refund_count: 0,
    net_teacher_share: 0,
    avg_transaction_value: 0, // placeholder — computed below
    settled_count: rows.filter((r) => r.status === 'settled').length,
    paid_count: rows.filter((r) => r.status === 'paid').length,
    refunded_count: rows.filter((r) => r.status === 'refunded').length,
    reversed_count: rows.filter((r) => r.status === 'reversed').length,
    pending_count: rows.filter((r) => r.status === 'pending').length,
    failed_count: rows.filter((r) => r.status === 'failed').length,
  };

  // v110: compute successful_count + avg_transaction_value AFTER the status
  // counts are populated (since they depend on paid_count + settled_count).
  // Refunds: the teacher's part of each completed refund is deducted from the
  // earnings figure so the card reconciles (earned − refunds = net).
  const refundsCents = refundRows.reduce((a, r) => a + Math.round(Number(r.teacher_part ?? 0) * 100), 0);
  summary.total_refunds = refundsCents / 100;
  summary.refund_count = refundRows.length;
  summary.net_teacher_share = Math.round(sumCents((r) => r.teacher_share) - refundsCents) / 100;

  summary.successful_count = summary.paid_count + summary.settled_count;
  summary.avg_transaction_value = summary.successful_count > 0
    ? summary.total_teacher_share / summary.successful_count
    : 0;

  // ── Map to public-safe shape (enriched with batch lookups) ──
  const transactions = rows.map((r: any) => ({
    id: r.id,
    order_id: r.order_id,
    subject_id: r.subject_id,
    subject_name: subjectNameMap.get(r.subject_id) ?? '—',
    student_name: studentNameMap.get(r.student_id) ?? '—',
    // Generic payment_order_id — sourced from orders.provider_order_ref.
    // For Paymob: the numeric Paymob Order ID (e.g. "625912253").
    // For future gateways: that gateway's Order ID.
    // NULL for orders that haven't initiated payment or are free.
    // The UI filters out placeholders before displaying.
    payment_order_id: r.order_id ? (paymentOrderIdMap.get(r.order_id) ?? null) : null,
    // Real gateway transaction number only (digits before the colon). The stored
    // provider_payment_id itself is never returned.
    gateway_txn_id: paymobTransactionIdFromReference(r.provider_payment_id),
    currency: r.currency,
    gross_amount: Number(r.gross_amount),
    platform_share: splitLedgerRowForDisplay(r, onTopMap).platform_share,
    teacher_share: Number(r.teacher_share),
    gateway_fee: splitLedgerRowForDisplay(r, onTopMap).gateway_fee,
    net_amount: Number(r.net_amount),
    commission_rate: Number(r.commission_rate),
    status: r.status,
    created_at: r.created_at,
  }));

  // ── Subjects list (for filter dropdown) ──
  const subjectsForFilter: { subject_id: string; subject_name: string }[] = [];
  const seenSubjectIds = new Set<string>();
  for (const r of rows) {
    if (r.subject_id && !seenSubjectIds.has(r.subject_id)) {
      seenSubjectIds.add(r.subject_id);
      subjectsForFilter.push({
        subject_id: r.subject_id,
        subject_name: subjectNameMap.get(r.subject_id) ?? '—',
      });
    }
  }

  // ── Lookup the teacher's current commission_rate (from users table).
  // This is the PER-TEACHER rate (null = falls back to the global
  // commission_rates row). Used by the UI to display a commission card
  // in the teacher's financial dashboard. ──
  let teacherCommissionRate: number | null = null;
  {
    const { data: teacherRow } = await supabaseServer
      .from('users')
      .select('commission_rate')
      .eq('id', teacherId)
      .maybeSingle();
    teacherCommissionRate = (teacherRow as { commission_rate: number | null } | null)?.commission_rate ?? null;
  }

  // ── Lookup the global commission rate (for fallback display when
  // the teacher's per-teacher rate is NULL). The UI shows this
  // directly instead of "عام" — per the user's instruction to
  // remove the "general" classification. ──
  let globalCommissionRate: number = 0;
  {
    const { data: commissionRow } = await supabaseServer
      .from('commission_rates')
      .select('rate_percentage')
      .eq('is_active', true)
      .order('effective_from', { ascending: false })
      .limit(1)
      .maybeSingle();
    globalCommissionRate = (commissionRow as { rate_percentage: number } | null)?.rate_percentage ?? 0;
  }

  // v113: resolved rate = per-teacher rate (if set) OR global rate.
  // The UI shows this directly — no "عام" label.
  const resolvedCommissionRate = teacherCommissionRate ?? globalCommissionRate;

  return NextResponse.json({
    success: true,
    filters: {
      date_from: dateFrom ?? null,
      date_to: dateTo ?? null,
      subject_id: subjectId ?? null,
      status: status ?? null,
    },
    summary: {
      total_gross: summary.total_gross.toFixed(2),
      total_teacher_share: summary.total_teacher_share.toFixed(2),
      // v230: net of completed refunds — what the teacher actually keeps.
      total_refunds: summary.total_refunds.toFixed(2),
      refund_count: summary.refund_count,
      net_teacher_share: summary.net_teacher_share.toFixed(2),
      refund_fee_part: (refundFeeCents / 100).toFixed(2),
      closing_balance: closingBalance.toFixed(2),
      available_balance: availableBalance.toFixed(2),
      held_balance: heldBalance.toFixed(2),
      avg_net_per_student: (uniqueStudents > 0 ? summary.net_teacher_share / uniqueStudents : 0).toFixed(2),
      avg_sale_price: (summary.transaction_count > 0 ? summary.total_gross / summary.transaction_count : 0).toFixed(2),
      total_platform_share: summary.total_platform_share.toFixed(2),
      total_gateway_fee: summary.total_gateway_fee.toFixed(2),
      transaction_count: summary.transaction_count,
      active_subscriptions: summary.active_subscriptions,
      unique_students: summary.unique_students,
      avg_net_income: summary.avg_net_income.toFixed(2),
      successful_count: summary.successful_count,
      avg_transaction_value: summary.avg_transaction_value.toFixed(2),
      settled_count: summary.settled_count,
      paid_count: summary.paid_count,
      refunded_count: summary.refunded_count,
      reversed_count: summary.reversed_count,
      pending_count: summary.pending_count,
      failed_count: summary.failed_count,
      // v113: teacher's current per-teacher commission rate (null = global).
      // The UI shows resolved_commission_rate directly — no "عام" label.
      commission_rate: teacherCommissionRate,
      resolved_commission_rate: resolvedCommissionRate,
    },
    transactions,
    subjects: subjectsForFilter,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
