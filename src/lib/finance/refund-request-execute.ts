import { supabaseServer } from '@/lib/supabase-server';
import { refundLedgerRow } from '@/lib/finance/refund-service';
import { refundSelectedCourses } from '@/lib/finance/refund-batch';
import { notifyUser } from '@/lib/notifications-service';

/**
 * Executing the refund behind an approved refund request.
 *
 * Approving a request (admin or teacher) only records the decision. The money
 * moves in a second, explicit step from the same screen, and it runs exactly the
 * existing ledger refund: Paymob when the purchase has a gateway transaction,
 * manual bookkeeping otherwise. When that refund succeeds the request moves to
 * 'refunded' and the student is told, so their own list shows the final state.
 */

export type ExecuteActor = { id: string; role: 'admin' | 'superadmin' | 'teacher' };

export interface ExecuteRefundRequestOptions {
  requestId: string;
  actor: ExecuteActor;
  /** Book the refund by hand (no gateway call). */
  manual?: boolean;
  reason?: string;
}

export interface ExecuteRefundRequestResult {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string): ExecuteRefundRequestResult => ({ status, body: { success: false, error } });

export async function executeApprovedRefundRequest(opts: ExecuteRefundRequestOptions): Promise<ExecuteRefundRequestResult> {
  const { data: rowData } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, ledger_id, status')
    .eq('id', opts.requestId)
    .maybeSingle();
  const row = rowData as {
    id: string; order_id: string; student_id: string; subject_id: string | null;
    teacher_id: string | null; ledger_id: string | null; status: string;
  } | null;
  if (!row) return fail(404, 'الطلب غير موجود');

  // A teacher only ever touches requests on their own courses.
  if (opts.actor.role === 'teacher' && row.teacher_id !== opts.actor.id) {
    return fail(403, 'هذا الطلب ليس لمقرراتك');
  }
  if (row.status === 'refunded') return fail(409, 'تم استرداد هذا الطلب بالفعل');
  if (row.status !== 'approved') return fail(409, 'لم تتم الموافقة على الطلب بعد');

  // The ledger row the money comes back from: the one saved on the request, else
  // the paid/settled row for that purchase and course.
  let ledgerId = row.ledger_id;
  if (!ledgerId) {
    let q = supabaseServer
      .from('financial_ledger')
      .select('id')
      .eq('order_id', row.order_id)
      .in('status', ['paid', 'settled']);
    if (row.subject_id) q = q.eq('subject_id', row.subject_id);
    const { data: led } = await q.limit(1).maybeSingle();
    ledgerId = (led as { id?: string } | null)?.id ?? null;
  }
  if (!ledgerId) return fail(400, 'لا يوجد سجل مالي قابل للاسترداد لهذه العملية');

  const out = opts.actor.role === 'teacher'
    ? await refundSelectedCourses({
        actor: { id: opts.actor.id, role: 'teacher' },
        ledgerIds: [ledgerId],
        manual: opts.manual,
        reason: opts.reason,
      })
    : await refundLedgerRow(ledgerId, {
        actor: { id: opts.actor.id, role: opts.actor.role === 'superadmin' ? 'superadmin' : 'admin' },
        manual: opts.manual,
        reason: opts.reason,
      });

  if (out.status !== 200 || (out.body as { success?: boolean }).success !== true) {
    // The refusal is part of the request's own story: an approved request whose
    // refund was refused must not read as done anywhere.
    const detail = String((out.body as { detail?: unknown; error?: unknown }).detail ?? (out.body as { error?: unknown }).error ?? '').slice(0, 400);
    await supabaseServer
      .from('refund_requests')
      .update({
        execution_status: 'failed',
        execution_error: detail || null,
        last_execution_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', 'approved');
    return { status: out.status, body: out.body as Record<string, unknown> };
  }

  const mode = (out.body as { mode?: string }).mode ?? (opts.manual ? 'manual' : 'gateway');
  await supabaseServer
    .from('refund_requests')
    .update({
      status: 'refunded',
      refunded_at: new Date().toISOString(),
      refunded_by: opts.actor.id,
      refund_mode: mode,
      execution_status: 'completed',
      execution_error: null,
      last_execution_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id)
    .eq('status', 'approved'); // never overwrite a concurrent decision

  try {
    const { data: subj } = row.subject_id
      ? await supabaseServer.from('subjects').select('name, join_code').eq('id', row.subject_id).maybeSingle()
      : { data: null };
    const subjectName = (subj as { name?: string } | null)?.name ?? 'المقرر';
    const subjectCode = (((subj as { join_code?: string | null } | null)?.join_code) ?? '').trim();
    const subjectRef = subjectCode ? `«${subjectName}» (كود: ${subjectCode})` : `«${subjectName}»`;
    const refundedAmount = Number((out.body as { amount?: number | string }).amount ?? 0);
    const amountText = refundedAmount > 0 ? ` بمبلغ ${refundedAmount.toFixed(2)}` : '';
    await notifyUser(
      row.student_id,
      'refund_request_result',
      'تم استرداد المبلغ',
      `تم استرداد قيمة ${subjectRef}${amountText} وإرجاعها لك.`,
      '/dashboard',
    );
  } catch {
    // The refund is done and recorded; a failed notification must not undo it.
  }

  return {
    status: 200,
    body: { success: true, request_status: 'refunded', mode, ledger_id: ledgerId, refund: out.body },
  };
}
