import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { buildAutoPayoutPreview, publicPreview } from '@/lib/payment/payout-domain/auto-payout-preview';
import { isAutoPayoutLive } from '@/lib/payment/payout-domain/adapters/paymob-payout-config';
import { supabaseServer } from '@/lib/supabase-server';
import { refundWindowCutoffIso } from '@/lib/finance/refund-window';
import { getOpenDebitCents, toCents, fromCents } from '@/lib/finance/teacher-debits';
import { pickWholeEntries, splitSettlement } from '@/lib/finance/settlement-plan';
import { previewRefundRecovery } from '@/lib/payment/payout-domain/refund-preview';
import { netCompletedRefunds } from '@/lib/payment/payout-domain/repository';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/admin/teachers/[id]/payout-preview
 * Read-only. Tells the admin whether this settlement will go out
 * automatically, to whom (recipient name + masked method) and how much
 * (net of the platform commission). Never returns full account numbers.
 *
 * For a manual settlement it also returns the amount that will actually be
 * available and the refund deduction that will be applied, so the preview the
 * admin sees before transferring matches what the settlement will record.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id: teacherId } = await ctx.params;

  const { data: row } = await supabaseServer
    .from('users')
    .select('auto_payout_enabled')
    .eq('id', teacherId)
    .maybeSingle();
  const auto = (row as { auto_payout_enabled: boolean | null } | null)?.auto_payout_enabled === true && isAutoPayoutLive();
  if (!auto) {
    return NextResponse.json({ success: true, auto_payout: false, manual_preview: await buildManualPreview(teacherId, request) });
  }
  const preview = await buildAutoPayoutPreview(teacherId);
  return NextResponse.json({ success: true, auto_payout: true, preview: publicPreview(preview) });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

/**
 * The manual settlement preview, computed exactly the way the settle route
 * computes it: whole eligible ledger rows up to the requested amount, minus the
 * teacher's open debt, then the refund recovery that the settle route applies
 * after inserting the payout. Read-only: nothing is written.
 */
async function buildManualPreview(teacherId: string, request: NextRequest) {
  const requestedAmount = Number(new URL(request.url).searchParams.get('amount') ?? 0);
  if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) {
    return { available: 0, refund_deduction: 0, net_after_refund: 0 };
  }
  const { data: eligible } = await supabaseServer
    .from('financial_ledger')
    .select('id, teacher_share')
    .eq('teacher_id', teacherId)
    .eq('status', 'paid')
    .lte('created_at', await refundWindowCutoffIso())
    .order('created_at', { ascending: true });
  const rows = (eligible ?? []) as Array<{ id: string; teacher_share: number }>;
  let unlinked = rows;
  if (rows.length > 0) {
    const { data: linked } = await supabaseServer
      .from('teacher_payout_ledger_entries')
      .select('ledger_id')
      .in('ledger_id', rows.map((r) => r.id));
    const taken = new Set(((linked ?? []) as Array<{ ledger_id: string }>).map((l) => l.ledger_id));
    unlinked = rows.filter((r) => !taken.has(r.id));
  }
  // Same netting the settlement itself applies: a partial refund leaves the row
  // `paid`, so the preview must not show money the payout will never pay.
  const netted = await netCompletedRefunds(unlinked as Array<{ id: string; teacher_share: unknown; gross_amount?: unknown }>);
  const { picked } = pickWholeEntries(
    netted as unknown as Array<{ id: string; teacher_share: number; order_id: string; student_id: string; subject_id: string; currency: string; gross_amount: number; platform_share: number; gateway_fee: number; net_amount: number; commission_rate: number; gateway_id: string | null; provider_payment_id: string }>,
    toCents(requestedAmount),
  );
  const settled = picked.reduce((sum, e) => sum + Number(e.teacher_share), 0);
  const openDebitCents = await getOpenDebitCents(teacherId);
  const split = splitSettlement({ grossCents: toCents(settled), openDebitCents });
  const available = Math.max(0, fromCents(split.transferCents));

  const { data: refunds } = await supabaseServer
    .from('refunds')
    .select('teacher_part, teacher_recovered')
    .eq('teacher_id', teacherId)
    .eq('status', 'completed')
    .eq('teacher_was_settled', true)
    .order('completed_at', { ascending: true });
  const refundRows = ((refunds ?? []) as Array<{ teacher_part: number; teacher_recovered: number }>)
    .filter((r) => Number(r.teacher_recovered) < Number(r.teacher_part))
    .map((r) => ({ teacherPart: Number(r.teacher_part), teacherRecovered: Number(r.teacher_recovered) }));
  const deduction = previewRefundRecovery(refundRows, available);
  return {
    available: Math.round(available * 100) / 100,
    refund_deduction: deduction,
    net_after_refund: Math.round((available - deduction) * 100) / 100,
  };
}
