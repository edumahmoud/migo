import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import {
  cairoMonth,
  isValidMonth,
  monthRange,
  reconcileMonth,
  type MonthlyLedgerRow,
  type MonthlyRefundRow,
} from '@/lib/finance/teacher-monthly';
import { getOpenDebitCents, fromCents } from '@/lib/finance/teacher-debits';

/**
 * Attach the gateway fee each refund put on the teacher.
 *
 * The fee lives on `teacher_debits` (one row per refund, booked when the refund
 * completes) — the same rows the payout layer deducts from, so the card and the
 * payout can never disagree. A platform-performed refund has no row: the teacher
 * bore no fee, and `teacher_fee` stays 0.
 */
async function withTeacherFees<T extends MonthlyRefundRow & { id?: string }>(refunds: T[]): Promise<T[]> {
  const ids = refunds.map((r) => r.id).filter((id): id is string => Boolean(id));
  if (ids.length === 0) return refunds;
  const { data, error } = await supabaseServer
    .from('teacher_debits')
    .select('refund_id, amount')
    .in('refund_id', ids);
  if (error) {
    console.warn('[teacher/monthly-summary] debit read failed:', error.message);
    return refunds;
  }
  const feeByRefund = new Map<string, number>();
  for (const d of (data ?? []) as { refund_id: string; amount: number | string | null }[]) {
    feeByRefund.set(d.refund_id, Number(d.amount ?? 0));
  }
  return refunds.map((r) => ({ ...r, teacher_fee: r.id ? feeByRefund.get(r.id) ?? 0 : 0 }));
}

/**
 * GET /api/teacher/monthly-summary?month=YYYY-MM
 *
 * One Cairo calendar month of the authenticated teacher's money, as a
 * reconciliation: what the month earned, what came back as refunds, and the net.
 *
 * Read-only and display-only: nothing here writes, and payout eligibility keeps
 * reading `financial_ledger` status = paid/settled exactly as before.
 *
 * The teacher_id comes from the server session (auth.user.id) and is never
 * accepted from the client.
 */
export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  const teacherId = auth.user.id;

  const url = new URL(request.url);
  const monthParam = url.searchParams.get('month');
  if (monthParam && !isValidMonth(monthParam)) {
    return NextResponse.json(
      { success: false, error: 'صيغة الشهر غير صحيحة. استخدم YYYY-MM' },
      { status: 400 }
    );
  }
  const month = isValidMonth(monthParam) ? monthParam : cairoMonth();
  const { from, to } = monthRange(month);

  // Cairo days → a UTC window with one day of margin on each side. Rows are
  // matched again by Cairo calendar day inside reconcileMonth, so the margin
  // only ever adds rows that the filter then drops.
  const fromIso = new Date(Date.parse(`${from}T00:00:00Z`) - 86_400_000).toISOString();
  const toIso = new Date(Date.parse(`${to}T23:59:59Z`) + 86_400_000).toISOString();

  const [ledgerRes, refundsRes] = await Promise.all([
    supabaseServer
      .from('financial_ledger')
      .select('created_at, teacher_share, gross_amount, status')
      .eq('teacher_id', teacherId)
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .limit(5000),
    supabaseServer
      .from('refunds')
      .select('id, created_at, completed_at, amount, teacher_part, status')
      .eq('teacher_id', teacherId)
      .gte('created_at', fromIso)
      .lte('created_at', toIso)
      .limit(5000),
  ]);

  if (ledgerRes.error || refundsRes.error) {
    console.error('[teacher/monthly-summary] query error:', ledgerRes.error?.message ?? refundsRes.error?.message);
    return NextResponse.json(
      { success: false, error: 'فشل في قراءة ملخص الشهر' },
      { status: 500 }
    );
  }

  const monthly = reconcileMonth({
    month,
    ledger: (ledgerRes.data ?? []) as MonthlyLedgerRow[],
    refunds: await withTeacherFees((refundsRes.data ?? []) as MonthlyRefundRow[]),
  });

  // What the teacher still owes from refund fees — deducted from later payouts,
  // shown next to the month's net so the card and the payout agree.
  const openDebitCents = await getOpenDebitCents(teacherId, 'EGP');

  return NextResponse.json({ success: true, monthly, open_debits: fromCents(openDebitCents) });
}
