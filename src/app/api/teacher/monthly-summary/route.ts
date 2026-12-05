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
      .select('created_at, completed_at, amount, teacher_part, status')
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
    refunds: (refundsRes.data ?? []) as MonthlyRefundRow[],
  });

  // What the teacher still owes from refund fees — deducted from later payouts,
  // shown next to the month's net so the card and the payout agree.
  const openDebitCents = await getOpenDebitCents(teacherId, 'EGP');

  return NextResponse.json({ success: true, monthly, open_debits: fromCents(openDebitCents) });
}
