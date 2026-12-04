import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
// Side-effect import: registers the Paymob adapter in the gateway registry.
import '@/lib/payment/providers/paymob';
import { resolveGatewayById } from '@/lib/payment/resolver';
import { notifyUser } from '@/lib/notifications-service';
import { logPaymentEvent } from '@/lib/payment/logger';
import { paymobTransactionIdFromReference } from '@/lib/payment/utils';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/financial-ledger/[id]/refund
 *
 * Refunds the full amount the student paid.
 *
 *  - Paymob payments: the platform calls Paymob's refund API (same as pressing
 *    Refund in the Paymob dashboard). The ledger row becomes 'refunded' only
 *    after Paymob accepts the request.
 *  - Payments with no Paymob transaction (cash, agent, manual activation): the
 *    caller must send { manual: true }. Nothing is sent to a gateway; the
 *    refund is only recorded and the money is returned outside the system.
 *
 * Who bears the refund:
 *  - teacher_part  = ledger.teacher_share. Not yet settled: it simply drops out
 *    of what the teacher is owed. Already settled: it is taken from the
 *    teacher's next payouts (apply_refund_recoveries in settlement).
 *  - platform_part = the rest of the amount (platform share). The gateway fee
 *    was already taken by Paymob and stays a platform cost.
 *
 * Financial values on the ledger row are never modified, only its status.
 */
const BodySchema = z.object({
  manual: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
  amount: z.number().positive().max(10000000).optional(), // partial refund; omit for the full remaining amount
  revoke_access: z.boolean().optional(), // default: true on a full refund, false on a partial one
}).strict();

interface LedgerRow {
  id: string; status: string; payment_id: string; order_id: string; student_id: string;
  subject_id: string; teacher_id: string; gateway_id: string | null; provider_payment_id: string | null;
  currency: string; gross_amount: number; teacher_share: number; platform_share: number; gateway_fee: number;
}

function money(n: number): number { return Math.round(n * 100) / 100; }

export async function POST(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);
  const adminId = authResult.user.id;
  const { id } = await ctx.params;

  let raw: unknown = {};
  try { const t = await request.text(); raw = t ? JSON.parse(t) : {}; } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: 'البيانات غير صالحة' }, { status: 400 });
  }
  const { manual = false, reason, amount: requestedAmount, revoke_access: revokeOpt } = parsed.data;

  const { data: ledgerData, error: fetchErr } = await supabaseServer
    .from('financial_ledger')
    .select('id, status, payment_id, order_id, student_id, subject_id, teacher_id, gateway_id, provider_payment_id, currency, gross_amount, teacher_share, platform_share, gateway_fee')
    .eq('id', id)
    .maybeSingle();
  if (fetchErr || !ledgerData) {
    return NextResponse.json({ success: false, error: 'السجل المالي غير موجود' }, { status: 404 });
  }
  const ledger = ledgerData as LedgerRow;

  if (ledger.status === 'refunded') {
    return NextResponse.json({ success: false, error: 'هذا السجل مُسترد بالفعل' }, { status: 400 });
  }
  if (ledger.status === 'reversed') {
    return NextResponse.json({ success: false, error: 'هذا السجل معكوس — لا يمكن الاسترداد' }, { status: 400 });
  }
  if (ledger.status !== 'paid' && ledger.status !== 'settled') {
    return NextResponse.json({ success: false, error: `لا يمكن استرداد سجل بحالة: ${ledger.status}` }, { status: 400 });
  }

  // Is there a real Paymob transaction to refund?
  // provider_payment_id may be "<txId>" or "<txId>:<orderUuid>"; Paymob needs the bare txId.
  const txRef = paymobTransactionIdFromReference(ledger.provider_payment_id) ?? '';
  const hasGatewayTx = !!ledger.gateway_id && txRef !== '';
  let gatewayAdapter: Awaited<ReturnType<typeof resolveGatewayById>> | null = null;
  if (hasGatewayTx && !manual) {
    try {
      gatewayAdapter = await resolveGatewayById(ledger.gateway_id as string);
    } catch (resolveErr) {
      const code = (resolveErr as { code?: string } | null)?.code ?? 'UNKNOWN';
      return NextResponse.json({ success: false, error: 'تعذّر الوصول إلى بوابة الدفع الخاصة بهذه العملية', code }, { status: 502 });
    }
    if (gatewayAdapter.gateway.provider !== 'paymob' || !gatewayAdapter.adapter.refundPayment) {
      return NextResponse.json({ success: false, code: 'manual_required', error: 'بوابة هذه العملية لا تدعم الاسترداد الآلي. أعد المبلغ من لوحة البوابة ثم سجّل الاسترداد يدوياً.' }, { status: 400 });
    }
  } else if (!hasGatewayTx && !manual) {
    return NextResponse.json({ success: false, code: 'manual_required', error: 'لا توجد معاملة إلكترونية لهذه العملية (دفع نقدي أو تفعيل يدوي). يمكن تسجيل الاسترداد يدوياً فقط.' }, { status: 409 });
  }

  const gross = money(Number(ledger.gross_amount));
  const { data: prior } = await supabaseServer.from('refunds').select('amount').eq('ledger_id', ledger.id).in('status', ['completed', 'pending']);
  const alreadyRefunded = money(((prior ?? []) as { amount: number }[]).reduce((a, r) => a + Number(r.amount), 0));
  const remaining = money(gross - alreadyRefunded);
  if (remaining <= 0) {
    return NextResponse.json({ success: false, error: 'تم استرداد كامل المبلغ لهذه العملية' }, { status: 400 });
  }
  const amount = requestedAmount !== undefined ? money(requestedAmount) : remaining;
  if (amount <= 0 || amount > remaining) {
    return NextResponse.json({ success: false, error: `المبلغ يتجاوز المتبقي القابل للاسترداد (${remaining.toFixed(2)})` }, { status: 400 });
  }
  // The teacher and the platform each bear their own share of the refunded amount.
  const teacherPart = money(Number(ledger.teacher_share) * amount / gross);
  const platformPart = money(amount - teacherPart);
  const mode: 'gateway' | 'manual' = gatewayAdapter ? 'gateway' : 'manual';

  // 1. Reserve the refund (the unique index blocks a second live refund).
  const { data: refundRow, error: insErr } = await supabaseServer
    .from('refunds')
    .insert({
      ledger_id: ledger.id, payment_id: ledger.payment_id, order_id: ledger.order_id,
      student_id: ledger.student_id, subject_id: ledger.subject_id, teacher_id: ledger.teacher_id,
      gateway_id: ledger.gateway_id, provider_transaction_id: hasGatewayTx ? txRef : null,
      mode, amount, currency: ledger.currency,
      teacher_part: teacherPart, platform_part: platformPart,
      gateway_fee: money(Number(ledger.gateway_fee) * amount / gross),
      status: 'pending', reason: reason ?? null, initiated_by: adminId,
    })
    .select('id')
    .single();
  if (insErr || !refundRow) {
    if (insErr?.code === '23505') {
      return NextResponse.json({ success: false, error: 'يوجد استرداد قيد المعالجة أو مكتمل لهذه العملية' }, { status: 409 });
    }
    return NextResponse.json({ success: false, error: 'تعذّر تسجيل طلب الاسترداد' }, { status: 500 });
  }
  const refundId = (refundRow as { id: string }).id;

  // 2. Ask the gateway to refund (gateway mode only).
  let providerRefundId: string | null = null;
  if (gatewayAdapter) {
    try {
      const result = await gatewayAdapter.adapter.refundPayment!(
        { paymentReference: txRef, amount, reason },
        gatewayAdapter.gateway.credentials,
        gatewayAdapter.gateway.configuration,
      );
      if (!result.success) {
        await supabaseServer.from('refunds').update({
          status: 'failed', error_message: 'رفضت Paymob طلب الاسترداد', updated_at: new Date().toISOString(),
        }).eq('id', refundId);
        logPaymentEvent({ level: 'warn', operation: 'refundPayment', provider: 'paymob', paymentReference: txRef, success: false, message: 'Paymob rejected refund' });
        return NextResponse.json({ success: false, error: 'رفضت Paymob طلب الاسترداد. تأكد أن المعاملة ناجحة ولم تُسترد سابقاً.' }, { status: 502 });
      }
      providerRefundId = result.refundReference ?? null;
    } catch (err) {
      await supabaseServer.from('refunds').update({
        status: 'failed', error_message: 'تعذّر الاتصال بـ Paymob أو رُفض الطلب', updated_at: new Date().toISOString(),
      }).eq('id', refundId);
      logPaymentEvent({ level: 'error', operation: 'refundPayment', provider: 'paymob', paymentReference: txRef, success: false, message: err instanceof Error ? err.message : 'refund failed' });
      return NextResponse.json({ success: false, error: 'تعذّر تنفيذ الاسترداد لدى Paymob. لم يتغير شيء في السجل.' }, { status: 502 });
    }
    // Keep the gateway's refund id even if the next step fails.
    await supabaseServer.from('refunds').update({ provider_refund_id: providerRefundId }).eq('id', refundId);
  }

  // 3. Book it: ledger -> refunded, refund -> completed (atomic).
  const { data: fin, error: finErr } = await supabaseServer.rpc('finalize_refund', {
    p_refund_id: refundId, p_provider_refund_id: providerRefundId,
  });
  if (finErr) {
    console.error('[refund] finalize failed', { refundId, message: finErr.message });
    return NextResponse.json({
      success: false,
      error: gatewayAdapter
        ? 'تم الاسترداد لدى Paymob لكن فشل تسجيله في النظام. لا تكرر العملية، وراجع المطور برقم الاسترداد.'
        : 'فشل تسجيل الاسترداد',
      refund_id: refundId,
    }, { status: 500 });
  }
  const teacherWasSettled = !!(fin as { teacher_was_settled?: boolean } | null)?.teacher_was_settled;
  const fullyRefunded = !!(fin as { fully_refunded?: boolean } | null)?.fully_refunded;

  // 3b. Cancel the student's enrollment (default on a full refund). Skipped when
  // the student still has another paid, non-refunded payment for the same course.
  let accessRevoked = false;
  if (revokeOpt ?? fullyRefunded) {
    const { count: otherPaid } = await supabaseServer
      .from('financial_ledger').select('id', { count: 'exact', head: true })
      .eq('student_id', ledger.student_id).eq('subject_id', ledger.subject_id)
      .in('status', ['paid', 'settled']).neq('id', ledger.id);
    if ((otherPaid ?? 0) === 0) {
      const { error: revErr } = await supabaseServer
        .from('subject_students').update({ status: 'rejected' })
        .eq('subject_id', ledger.subject_id).eq('student_id', ledger.student_id).eq('status', 'approved');
      accessRevoked = !revErr;
      if (revErr) console.warn('[refund] enrollment revoke failed (non-fatal):', revErr.message);
    }
  }

  // 4. Tell the teacher (best effort).
  const { data: subj } = await supabaseServer.from('subjects').select('name').eq('id', ledger.subject_id).maybeSingle();
  const subjectName = (subj as { name?: string } | null)?.name ?? '';
  const teacherLine = teacherWasSettled
    ? `ستُخصم حصتك (${teacherPart.toFixed(2)} ${ledger.currency}) من تسويتك القادمة.`
    : `لم تكن حصتك (${teacherPart.toFixed(2)} ${ledger.currency}) قد سُوّيت، فأُزيلت من مستحقاتك.`;
  notifyUser(
    ledger.teacher_id,
    'payout',
    'تم استرداد عملية دفع',
    `تم استرداد ${amount.toFixed(2)} ${ledger.currency}${fullyRefunded ? '' : ' (استرداد جزئي)'} للطالب عن «${subjectName}». ${teacherLine}`,
    'financialManagement:history',
  ).catch((e) => console.warn('[refund] notifyUser failed (non-fatal):', e?.message || e));

  return NextResponse.json({
    success: true,
    message: mode === 'gateway' ? 'تم تنفيذ الاسترداد لدى Paymob وتسجيله.' : 'تم تسجيل الاسترداد يدوياً. أعد المبلغ للطالب خارج النظام.',
    refund_id: refundId,
    ledger_id: id,
    new_status: fullyRefunded ? 'refunded' : ledger.status, // ledger becomes status: 'refunded' once the full amount is returned
    fully_refunded: fullyRefunded,
    access_revoked: accessRevoked,
    mode,
    amount,
    teacher_part: teacherPart,
    platform_part: platformPart,
    teacher_was_settled: teacherWasSettled,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as HEAD, apiNotFound as OPTIONS };
