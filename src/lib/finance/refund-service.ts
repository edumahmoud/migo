import { splitRefund } from '@/lib/finance/refund-split';
import { fetchActualGatewayFee } from '@/lib/finance/gateway-fee-actuals';
import { effectiveGatewayFeeTeacherSharePct } from '@/lib/payment/gateway-fee-share';
import { supabaseServer } from '@/lib/supabase-server';
// Side-effect import: registers the Paymob adapter in the gateway registry.
import '@/lib/payment/providers/all';
import { resolveGatewayById } from '@/lib/payment/resolver';
import { notifyUser } from '@/lib/notifications-service';
import { logPaymentEvent } from '@/lib/payment/logger';
import { inspectProviderPayment, providerTransactionRef } from '@/lib/payment/provider-bridge';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';
import { triggerReceiptSweep } from '@/lib/email/receipts';
import { syncRefundStatusByRefund } from '@/lib/finance/refund-status';

/**
 * Refund of ONE ledger row (= one course of one purchase), always for the full amount
 * the student paid for that course (minus anything already refunded on it).
 *
 *  - Gateway payments: the platform calls the gateway adapter's refund API (any provider
 *    whose capabilities declare refunds). The ledger row becomes 'refunded' only after
 *    the gateway accepts the request.
 *  - Payments with no gateway transaction (cash, agent, manual activation): the caller
 *    must send manual = true. Nothing is sent to a gateway; the refund is only recorded.
 *
 * Who bears the refund:
 *  - See refund-split.ts. Platform refund: teacher_part = ledger.teacher_share (unsettled: drops
 *    out of what the teacher is owed; settled: recovered from the teacher's next payouts); the
 *    platform bears the gateway fee. Teacher/agent refund: teacher_part = share + gateway fee.
 */
export interface RefundActor { id: string; role: 'admin' | 'superadmin' | 'teacher' | 'agent'; /** For role 'agent': the teacher the agent works under. Scope = that teacher's courses. */ scopeTeacherId?: string }
export interface RefundOptions { actor: RefundActor; manual?: boolean; reason?: string; revokeAccess?: boolean }
export interface RefundOutcome { status: number; body: Record<string, unknown> }

interface LedgerRow {
  id: string; status: string; payment_id: string; order_id: string; student_id: string;
  subject_id: string; teacher_id: string; gateway_id: string | null; provider_payment_id: string | null;
  currency: string; gross_amount: number; teacher_share: number; platform_share: number; gateway_fee: number;
  gateway_order_id: string | null;
}

function money(n: number): number { return Math.round(n * 100) / 100; }
/**
 * Whether this ledger row has a real gateway transaction behind it.
 *
 * The reference has to look like the gateway's own transaction id, not one of our
 * internal markers (free_plan, manual_cash, order_…), and the row has to name a
 * gateway at all. Kashier's TX-… and Paymob's numeric id both qualify.
 */
export function hasGatewayTransaction(gatewayId: string | null, reference: string | null): boolean {
  return !!gatewayId && !!gatewayTransactionRefFromReference(gatewayId, reference);
}


export async function refundLedgerRow(id: string, opts: RefundOptions): Promise<RefundOutcome> {
  const adminId = opts.actor.id;
  const manual = opts.manual ?? false;
  const reason = opts.reason;
  const revokeOpt = opts.revokeAccess;
  const { data: ledgerData, error: fetchErr } = await supabaseServer
    .from('financial_ledger')
    .select('id, status, payment_id, order_id, student_id, subject_id, teacher_id, gateway_id, provider_payment_id, currency, gross_amount, teacher_share, platform_share, gateway_fee, gateway_order_id')
    .eq('id', id)
    .maybeSingle();
  if (fetchErr || !ledgerData) {
    return { status: 404, body: { success: false, error: 'السجل المالي غير موجود' } };
  }
  const ledger = ledgerData as LedgerRow;
  if ((opts.actor.role === 'teacher' && ledger.teacher_id !== opts.actor.id) || (opts.actor.role === 'agent' && (!opts.actor.scopeTeacherId || ledger.teacher_id !== opts.actor.scopeTeacherId))) {
    return { status: 404, body: { success: false, error: 'السجل المالي غير موجود' } };
  }

  if (ledger.status === 'refunded') {
    return { status: 400, body: { success: false, error: 'هذا السجل مُسترد بالفعل' } };
  }
  if (ledger.status === 'reversed') {
    return { status: 400, body: { success: false, error: 'هذا السجل معكوس — لا يمكن الاسترداد' } };
  }
  if (ledger.status !== 'paid' && ledger.status !== 'settled') {
    return { status: 400, body: { success: false, error: `لا يمكن استرداد سجل بحالة: ${ledger.status}` } };
  }

  // Is there a real gateway transaction to refund?
  // provider_payment_id may be "<txId>" or "<txId>:<orderUuid>"; the gateway's
  // own adapter says what its transaction id looks like.
  //
  // A ledger row can also be written before its gateway reference is posted (the
  // fee job fills it later). The payments row for the same purchase always holds
  // the provider's transaction id, so it is read as the fallback: without it a
  // card payment through Kashier looked like cash and the refund was refused with
  // "no electronic transaction" although TX-… was sitting on the payments row.
  let rawReference = (ledger.provider_payment_id ?? '').trim();
  if (!hasGatewayTransaction(ledger.gateway_id, rawReference) && ledger.payment_id) {
    const { data: paymentRow } = await supabaseServer
      .from('payments')
      .select('provider_payment_id')
      .eq('id', ledger.payment_id)
      .maybeSingle();
    const fromPayment = ((paymentRow as { provider_payment_id?: string | null } | null)?.provider_payment_id ?? '').trim();
    if (hasGatewayTransaction(ledger.gateway_id, fromPayment)) rawReference = fromPayment;
  }
  const hasGatewayTx = hasGatewayTransaction(ledger.gateway_id, rawReference);
  let gatewayAdapter: Awaited<ReturnType<typeof resolveGatewayById>> | null = null;
  if (hasGatewayTx && !manual) {
    try {
      gatewayAdapter = await resolveGatewayById(ledger.gateway_id as string);
    } catch (resolveErr) {
      const code = (resolveErr as { code?: string } | null)?.code ?? 'UNKNOWN';
      return { status: 502, body: { success: false, error: 'تعذّر الوصول إلى بوابة الدفع الخاصة بهذه العملية', code } };
    }
    // Any gateway that declares and implements refunds can be refunded here.
    if (!gatewayAdapter.adapter.capabilities.supportsRefund || !gatewayAdapter.adapter.refundPayment) {
      return { status: 400, body: { success: false, code: 'manual_required', error: 'بوابة هذه العملية لا تدعم الاسترداد الآلي. أعد المبلغ من لوحة البوابة ثم سجّل الاسترداد يدوياً.' } };
    }
  } else if (!hasGatewayTx && !manual) {
    return { status: 409, body: { success: false, code: 'manual_required', error: 'لا توجد معاملة إلكترونية لهذه العملية (دفع نقدي أو تفعيل يدوي). يمكن تسجيل الاسترداد يدوياً فقط.' } };
  }
  const providerName = gatewayAdapter?.gateway.provider ?? null;
  const gatewayLabel = gatewayAdapter?.gateway.displayName ?? providerName ?? 'بوابة الدفع';
  const txRef = providerTransactionRef(providerName, rawReference) ?? '';

  // A Kashier refund is addressed by Kashier's own order id, not by the transaction
  // id we store. The column is filled at activation and by the fee drain; a row from
  // before that falls back to the order id inside the transaction detail, which is
  // also recorded so the next refund does not have to ask again.
  let providerOrderId = ledger.gateway_order_id ?? null;

  // A Kashier refund is addressed by Kashier's order id, and that id is already in our own
  // payments.raw_payload (kashierOrderId) for every card payment — it was recorded when the
  // payment landed, it just never reached this column. Read it from there before falling back
  // to the transaction reference, which Kashier answers with {"en":"Order not found"} because
  // its refund endpoint is keyed by order id, not by transaction id.
  if (gatewayAdapter && providerName === 'kashier' && !providerOrderId && ledger.payment_id) {
    const { data: payRow } = await supabaseServer
      .from('payments')
      .select('raw_payload')
      .eq('id', ledger.payment_id)
      .maybeSingle();
    const fromPayload = (payRow?.raw_payload as { kashierOrderId?: unknown } | null)?.kashierOrderId;
    if (typeof fromPayload === 'string' && fromPayload.trim()) {
      providerOrderId = fromPayload.trim();
      // Fill the column only when it is empty — never overwrite an id someone else already set —
      // and leave a trace of where the value came from, because a refund depends on this column.
      await supabaseServer
        .from('financial_ledger')
        .update({ gateway_order_id: providerOrderId })
        .eq('id', ledger.id)
        .is('gateway_order_id', null);
      try {
        await supabaseServer.from('audit_events').insert({
          category: 'finance',
          action: 'ledger_gateway_order_id_filled',
          severity: 'notice',
          actor_id: adminId,
          actor_email: null,
          target_type: 'financial_ledger',
          target_id: ledger.id,
          target_label: `order ${ledger.order_id}`,
          after_data: {
            gateway_order_id: providerOrderId,
            source: 'payments.raw_payload.kashierOrderId',
            payment_id: ledger.payment_id,
            provider: providerName,
          },
        });
      } catch { /* the trace is best-effort; the id itself is what the refund needs */ }
    }
  }

  if (gatewayAdapter && providerName === 'kashier' && !providerOrderId && txRef) {
    try {
      const detail = await fetchActualGatewayFee('kashier', txRef, gatewayAdapter.gateway.credentials as { secretKey?: string; apiKey?: string; apiBase?: string });
      if (detail.gatewayOrderId) {
        providerOrderId = detail.gatewayOrderId;
        await supabaseServer
          .from('financial_ledger')
          .update({ gateway_order_id: providerOrderId })
          .eq('id', ledger.id)
          .is('gateway_order_id', null);
      }
    } catch {
      // The refund still goes ahead with whatever id we have; the gateway's own
      // answer is what decides.
    }
  }

  const gross = money(Number(ledger.gross_amount));
  const { data: prior } = await supabaseServer.from('refunds').select('amount').eq('ledger_id', ledger.id).in('status', ['completed', 'pending']);
  const alreadyRefunded = money(((prior ?? []) as { amount: number }[]).reduce((a, r) => a + Number(r.amount), 0));
  const remaining = money(gross - alreadyRefunded);
  if (remaining <= 0) {
    return { status: 400, body: { success: false, error: 'تم استرداد كامل المبلغ لهذه العملية' } };
  }
  // A course is refunded in full: the whole amount still unrefunded on this row, never a part of it.
  const amount = remaining;
  // The teacher and the platform each bear their own share of the refunded amount.
  // Platform refund: the platform bears the gateway fee. Teacher/agent refund: the teacher bears it.
  // Who bears the gateway fee is the teacher's own agreement (v235), not who
  // pressed the button: on = the teacher bears it whoever performs the refund,
  // off (default) = the platform bears it in both cases.
  // One setting: the percentage of the gateway fee the teacher bears. The platform
  // carries the rest. 0 = the platform carries it all, 100 = the teacher does.
  const teacherSharePct = await effectiveGatewayFeeTeacherSharePct(ledger.teacher_id);
  const split = splitRefund({ teacherSharePct, gross, amount, teacherShare: Number(ledger.teacher_share), gatewayFee: Number(ledger.gateway_fee), provider: providerName });
  const teacherPart = split.teacherPart;
  const platformPart = split.platformPart;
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
      gateway_fee: split.gatewayFee,
      status: 'pending', reason: reason ?? null, initiated_by: adminId,
    })
    .select('id')
    .single();
  if (insErr || !refundRow) {
    if (insErr?.code === '23505') {
      return { status: 409, body: { success: false, error: 'يوجد استرداد قيد المعالجة أو مكتمل لهذه العملية' } };
    }
    return { status: 500, body: { success: false, error: 'تعذّر تسجيل طلب الاسترداد' } };
  }
  const refundId = (refundRow as { id: string }).id;

  // 2. Ask the gateway to refund (gateway mode only).
  let providerRefundId: string | null = null;
  if (gatewayAdapter) {
    try {
      const result = await gatewayAdapter.adapter.refundPayment!(
        { paymentReference: txRef, amount, reason, ...(providerOrderId ? { metadata: { kashierOrderId: providerOrderId } } : {}) },
        gatewayAdapter.gateway.credentials,
        gatewayAdapter.gateway.configuration,
      );
      if (!result.success) {
        await supabaseServer.from('refunds').update({
          status: 'failed', error_message: `رفضت ${gatewayLabel} طلب الاسترداد`, updated_at: new Date().toISOString(),
        }).eq('id', refundId);
        logPaymentEvent({ level: 'warn', operation: 'refundPayment', provider: providerName ?? 'gateway', paymentReference: txRef, success: false, message: 'the gateway rejected the refund' });
        return { status: 502, body: { success: false, error: `رفضت ${gatewayLabel} طلب الاسترداد. تأكد أن المعاملة ناجحة ولم تُسترد سابقاً.` } };
      }
      providerRefundId = result.refundReference ?? null;
    } catch (err) {
      // Keep the gateway's own words: a refusal nobody can read is a refusal nobody
      // can fix, and the operator is the one who has to decide what to do next.
      const detail = (err instanceof Error ? err.message : 'refund failed').slice(0, 300);
      await supabaseServer.from('refunds').update({
        status: 'failed', error_message: `تعذّر الاتصال بـ${gatewayLabel} أو رُفض الطلب: ${detail}`, updated_at: new Date().toISOString(),
      }).eq('id', refundId);
      logPaymentEvent({ level: 'error', operation: 'refundPayment', provider: providerName ?? 'gateway', paymentReference: txRef, success: false, message: detail });
      return { status: 502, body: { success: false, error: `تعذّر تنفيذ الاسترداد لدى ${gatewayLabel}. لم يتغير شيء في السجل.`, detail } };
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
    return { status: 500, body: {
      success: false,
      error: gatewayAdapter
        ? `تم الاسترداد لدى ${gatewayLabel} لكن فشل تسجيله في النظام. لا تكرر العملية، وراجع المطور برقم الاسترداد.`
        : 'فشل تسجيل الاسترداد',
      refund_id: refundId,
    } };
  }
  const teacherWasSettled = !!(fin as { teacher_was_settled?: boolean } | null)?.teacher_was_settled;
  const fullyRefunded = !!(fin as { fully_refunded?: boolean } | null)?.fully_refunded;

  // Teacher-borne gateway fee: the share is cancelled with the sale (never paid, or recovered
  // from the next payouts when already settled); the fee is always taken from the teacher's
  // next payouts. The existing recovery job takes teacher_part - teacher_recovered, so mark the
  // row as owing and pre-credit the share that is cancelled by the refund itself.
  if (split.teacherFee > 0) {
    await supabaseServer.from('refunds').update({
      teacher_was_settled: true,
      teacher_recovered: teacherWasSettled ? 0 : split.teacherShare,
      updated_at: new Date().toISOString(),
    }).eq('id', refundId);
  }

  // Keep payments/orders in step with the money that actually came back.
  // Non-fatal: the refund itself is already recorded.
  try {
    await syncRefundStatusByRefund(refundId);
  } catch (e) {
    console.warn('[refund] status sync failed (non-fatal):', e instanceof Error ? e.message : e);
  }

  // 3b. Cancel the student's enrollment (default on a full refund). Skipped when
  // the student still has another paid, non-refunded payment for the same course.
  let accessRevoked = false;
  if (revokeOpt ?? fullyRefunded) {
    const { count: otherPaid } = await supabaseServer
      .from('financial_ledger').select('id', { count: 'exact', head: true })
      .eq('student_id', ledger.student_id).eq('subject_id', ledger.subject_id)
      .in('status', ['paid', 'settled']).neq('id', ledger.id);
    if ((otherPaid ?? 0) === 0) {
      // The period goes with the access: leaving current_period_end behind let a
      // later purchase extend from the refunded period's end instead of from the
      // new payment date (v243 also guards the activation RPC).
      const { error: revErr } = await supabaseServer
        .from('subject_students').update({
          status: 'rejected',
          current_period_start: null,
          current_period_end: null,
          next_billing_at: null,
        })
        .eq('subject_id', ledger.subject_id).eq('student_id', ledger.student_id).eq('status', 'approved');
      accessRevoked = !revErr;
      if (revErr) console.warn('[refund] enrollment revoke failed (non-fatal):', revErr.message);
    }
  }

  // 4. Tell the teacher (best effort).
  // `subjects` carries the course code in join_code; asking for a `code` column
  // failed the whole select, which is why the course name came out empty.
  const { data: subj } = await supabaseServer.from('subjects').select('name, join_code').eq('id', ledger.subject_id).maybeSingle();
  const subjectName = (subj as { name?: string } | null)?.name?.trim() || 'المقرر';
  const subjectCode = (((subj as { join_code?: string | null } | null)?.join_code) ?? '').trim();
  const subjectRef = subjectCode ? `«${subjectName}» (كود: ${subjectCode})` : `«${subjectName}»`;
  const { data: stuRow } = await supabaseServer.from('users').select('name').eq('id', ledger.student_id).maybeSingle();
  const studentName = (stuRow as { name?: string } | null)?.name?.trim() || 'طالب';
  const cairo = (d: Date | string) => new Intl.DateTimeFormat('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', dateStyle: 'long', timeStyle: 'short' }).format(new Date(d));
  const { data: paidRow } = await supabaseServer.from('financial_ledger').select('created_at').eq('id', ledger.id).maybeSingle();
  const paidAt = (paidRow as { created_at?: string } | null)?.created_at;
  const cur = ledger.currency;
  const teacherLine = teacherWasSettled
    ? `كانت حصتك قد سُوّيت لك من قبل، لذلك سيُخصم مبلغها (${teacherPart.toFixed(2)} ${cur}) تلقائيًا من تسويتك القادمة.`
    : `لم تكن حصتك قد سُوّيت لك بعد، لذلك أُزيلت (${split.teacherShare.toFixed(2)} ${cur}) من مستحقاتك المعلّقة ولن تُدفع لك.`;
  const feeLine = split.teacherFee > 0
    ? `رسوم بوابة الدفع (${split.teacherFee.toFixed(2)} ${cur}) يتحملها من نفّذ الاسترداد، وتُخصم من تسوياتك القادمة.`
    : `رسوم بوابة الدفع (${split.gatewayFee.toFixed(2)} ${cur}) تتحملها المنصة ولا تُخصم منك.`;
  const teacherMsg = [
    `الطالب: ${studentName}`,
    `المقرر: «${subjectName}»`,
    ...(subjectCode ? [`كود المقرر: ${subjectCode}`] : []),
    `رقم عملية البوابة: ${txRef || 'لا يوجد (دفع نقدي أو تفعيل يدوي)'}`,
    ...(paidAt ? [`تاريخ الدفع: ${cairo(paidAt)}`] : []),
    `تاريخ الاسترداد: ${cairo(new Date())}`,
    `المبلغ الذي دفعه الطالب: ${gross.toFixed(2)} ${cur}`,
    `المبلغ المسترد للطالب: ${amount.toFixed(2)} ${cur}${fullyRefunded ? '' : ' (استرداد جزئي)'}`,
    `حصتك من هذه العملية: ${split.teacherShare.toFixed(2)} ${cur}`,
    feeLine,
    '',
    `ما حدث لحصتك: ${teacherLine}`,
    'المطلوب منك: لا شيء. وللاستفسار تواصل مع إدارة المنصة.',
  ].join('\n');
  // Awaited on purpose: a promise left running after the response is cut off on serverless,
  // which is why these notices used to go missing.
  try {
    await notifyUser(
      ledger.teacher_id,
      'payout',
      'تم استرداد اشتراك أحد طلابك',
      teacherMsg,
      'financialManagement:history',
    );
  } catch (e) { console.warn('[refund] teacher notify failed (non-fatal):', e instanceof Error ? e.message : e); }
  // The student: which course, and that it is closed.
  try {
    await notifyUser(
      ledger.student_id,
      'enrollment',
      'تم استرداد مبلغ اشتراكك',
      `تم استرداد ${amount.toFixed(2)} ${ledger.currency} عن مقرر ${subjectRef}${accessRevoked ? ' وتم إغلاق المقرر لديك' : ''}.${mode === 'gateway' ? ' يصل المبلغ إلى وسيلة الدفع نفسها وقد يستغرق ذلك عدة أيام حسب البنك.' : ' يُعاد المبلغ إلى وسيلة الدفع نفسها التي استُخدمت في عملية الشراء.'}`,
    );
  } catch (e) { console.warn('[refund] student notify failed (non-fatal):', e instanceof Error ? e.message : e); }
  // Receipt email to the student (after the response; never blocks or fails the refund).
  triggerReceiptSweep();
  // 4. Read the gateway's own record (inquiry) instead of trusting the call reply or the
  //    webhook alone. Best effort: the adapter reports when it cannot check; never blocks
  //    the refund.
  let gatewayCheck: { refunded_cents: number | null; is_refunded: boolean | null; checked: boolean } = { refunded_cents: null, is_refunded: null, checked: false };
  if (gatewayAdapter) {
    const facts = await inspectProviderPayment(gatewayAdapter, txRef);
    gatewayCheck = { refunded_cents: facts.refundedCents, is_refunded: facts.isRefunded, checked: facts.checked };
    if (facts.checked) {
      await supabaseServer.from('refunds').update({
        verified_at: new Date().toISOString(),
        verified_paymob_refunded_cents: facts.refundedCents ?? 0,
        updated_at: new Date().toISOString(),
      }).eq('id', refundId);
    }
    logPaymentEvent({ level: gatewayCheck.checked ? 'info' : 'warn', operation: 'refundPayment', provider: providerName ?? 'gateway', orderId: ledger.order_id, paymentReference: txRef, success: gatewayCheck.checked, message: gatewayCheck.checked
      ? `inquiry after refund: cumulative refunded ${(gatewayCheck.refunded_cents ?? 0) / 100} ${ledger.currency}, is_refunded ${gatewayCheck.is_refunded}, this refund ${amount.toFixed(2)}`
      : 'inquiry after refund not available (gateway cannot check, or unreachable)' });
  }
  logPaymentEvent({ level: 'info', operation: 'refundPayment', provider: mode === 'gateway' ? (providerName ?? 'gateway') : 'manual', orderId: ledger.order_id, paymentReference: txRef || undefined, success: true, message: `refund completed: ${amount.toFixed(2)} ${ledger.currency}, ledger ${ledger.id}, mode ${mode}, by ${opts.actor.role}` });

  // A refund executed from the ledger screen (or a batch) also closes the student's
  // request for it, so the request list and the student's own list stop showing it
  // as approved-but-pending money.
  try {
    await supabaseServer
      .from('refund_requests')
      .update({
        status: 'refunded',
        refunded_at: new Date().toISOString(),
        refunded_by: opts.actor.id,
        refund_mode: mode,
        updated_at: new Date().toISOString(),
      })
      .eq('ledger_id', ledger.id)
      .in('status', ['approved', 'pending']);
  } catch (e) { console.warn('[refund] closing the refund request failed (non-fatal):', e instanceof Error ? e.message : e); }

  return { status: 200, body: {
    success: true,
    message: mode === 'gateway' ? 'تم تنفيذ الاسترداد لدى Paymob وتسجيله.' : 'تم تسجيل الاسترداد يدوياً. أعد المبلغ للطالب خارج النظام.',
    refund_id: refundId,
    ledger_id: id,
    new_status: fullyRefunded ? 'refunded' : ledger.status, // ledger becomes status: 'refunded' once the full amount is returned
    fully_refunded: fullyRefunded,
    access_revoked: accessRevoked,
    mode,
    amount,
    gateway_check: gatewayCheck,
    teacher_part: teacherPart,
    platform_part: platformPart,
    teacher_was_settled: teacherWasSettled,
  } };
}

