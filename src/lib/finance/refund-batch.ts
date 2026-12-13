import { supabaseServer } from '@/lib/supabase-server';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';
import { refundLedgerRow, type RefundActor, type RefundOutcome } from '@/lib/finance/refund-service';

/**
 * Refund of the courses a user ticked inside ONE purchase. Each ticked course is refunded
 * in full at the price stored in the ledger (never typed in by the user).
 * Everything is checked first; nothing is sent to the gateway unless every check passes.
 */
export interface BatchOptions { actor: RefundActor; ledgerIds: string[]; manual?: boolean; reason?: string }

interface Row {
  id: string; status: string; student_id: string; subject_id: string; teacher_id: string;
  gateway_id: string | null; provider_payment_id: string | null; payment_id: string; gross_amount: number; currency: string;
}
const money = (n: number) => Math.round(n * 100) / 100;
const fail = (status: number, error: string, extra: Record<string, unknown> = {}): RefundOutcome =>
  ({ status, body: { success: false, error, ...extra } });

export async function refundSelectedCourses(opts: BatchOptions): Promise<RefundOutcome> {
  const ids = [...new Set(opts.ledgerIds)];
  if (ids.length === 0 || ids.length > 25) return fail(400, 'اختر مقررًا واحدًا على الأقل');

  const cols = 'id, status, student_id, subject_id, teacher_id, gateway_id, provider_payment_id, payment_id, gross_amount, currency';
  const { data: selData } = await supabaseServer.from('financial_ledger').select(cols).in('id', ids);
  let selected = (selData ?? []) as Row[];
  if (opts.actor.role === 'teacher') selected = selected.filter((r) => r.teacher_id === opts.actor.id);
  if (opts.actor.role === 'agent') selected = selected.filter((r) => !!opts.actor.scopeTeacherId && r.teacher_id === opts.actor.scopeTeacherId);
  if (selected.length !== ids.length) return fail(404, 'بعض المقررات المختارة غير موجودة');
  if (selected.some((r) => r.status !== 'paid' && r.status !== 'settled')) {
    return fail(400, 'بعض المقررات المختارة غير قابلة للاسترداد (مستردة بالفعل أو غير مدفوعة)');
  }

  // All ticked courses must belong to the same purchase (same gateway transaction, or the same manual payment).
  //
  // The reference is read for ANY gateway. It used to be parsed with the Paymob-only helper, which
  // matches digits alone, so a Kashier reference like TX-5565791866 read as "no gateway transaction"
  // and every Kashier purchase was pushed into manual recording even though it was paid online.
  const gatewayRef = (r: Row) => gatewayTransactionRefFromReference(null, r.provider_payment_id);
  const keyOf = (r: Row) => gatewayRef(r) ?? `p:${r.payment_id}`;
  const keys = new Set(selected.map(keyOf));
  if (keys.size !== 1) return fail(400, 'المقررات المختارة ليست من عملية شراء واحدة');
  const key = [...keys][0];
  if (new Set(selected.map((r) => r.student_id)).size !== 1) return fail(400, 'المقررات المختارة ليست لطالب واحد');

  // Purchase total and what is already refunded on it.
  let groupRows: Row[] = selected;
  if (!key.startsWith('p:')) {
    const { data } = await supabaseServer.from('financial_ledger').select(cols)
      .or(`provider_payment_id.eq.${key},provider_payment_id.like.${key}:%`);
    groupRows = (data ?? []) as Row[];
  }
  const groupIds = groupRows.map((r) => r.id);
  const paidTotal = money(groupRows.reduce((s, r) => s + Number(r.gross_amount), 0));
  const { data: refs } = await supabaseServer.from('refunds').select('amount').in('ledger_id', groupIds).in('status', ['completed', 'pending']);
  const refundedTotal = money(((refs ?? []) as { amount: number }[]).reduce((s, r) => s + Number(r.amount), 0));
  const { data: selRefs } = await supabaseServer.from('refunds').select('ledger_id, amount').in('ledger_id', ids).in('status', ['completed', 'pending']);
  const refundedBy = new Map<string, number>();
  for (const r of (selRefs ?? []) as { ledger_id: string; amount: number }[]) refundedBy.set(r.ledger_id, money((refundedBy.get(r.ledger_id) ?? 0) + Number(r.amount)));
  const requested = money(selected.reduce((s, r) => s + Math.max(0, Number(r.gross_amount) - (refundedBy.get(r.id) ?? 0)), 0));
  if (requested <= 0) return fail(400, 'تم استرداد كامل المبلغ لهذه المقررات');
  if (requested > money(paidTotal - refundedTotal)) {
    return fail(400, `إجمالي الاسترداد (${requested.toFixed(2)}) يتجاوز المتبقي من المدفوع لهذه العملية (${money(paidTotal - refundedTotal).toFixed(2)})`);
  }

  // Rows with no gateway transaction can only be recorded manually; ask once for all.
  // Manual means: no gateway row at all, or a reference we do not recognise as a gateway transaction.
  const needsManual = selected.some((r) => !r.gateway_id || !gatewayRef(r));
  if (needsManual && !opts.manual) {
    return fail(409, 'لا توجد معاملة إلكترونية لهذه العملية (دفع نقدي أو تفعيل يدوي). يمكن تسجيل الاسترداد يدويًا فقط.', {
      code: 'manual_required', total: requested, currency: selected[0].currency,
    });
  }

  const results: Array<{ ledger_id: string; ok: boolean; status: number; error?: string; amount?: number; mode?: string; refund_id?: string }> = [];
  for (const r of selected) {
    const out = await refundLedgerRow(r.id, { actor: opts.actor, manual: opts.manual, reason: opts.reason });
    const b = out.body as { success?: boolean; error?: string; amount?: number; mode?: string; refund_id?: string };
    results.push({ ledger_id: r.id, ok: out.status === 200 && b.success === true, status: out.status, error: b.error, amount: b.amount, mode: b.mode, refund_id: b.refund_id });
    if (!(out.status === 200 && b.success === true)) break; // stop at the first failure; earlier ones are already booked
  }
  const done = results.filter((x) => x.ok);
  const total = money(done.reduce((s, x) => s + (x.amount ?? 0), 0));
  const allOk = done.length === selected.length;
  return {
    status: allOk ? 200 : 207,
    body: {
      success: allOk, partial: !allOk && done.length > 0,
      message: allOk ? 'تم الاسترداد' : done.length > 0 ? 'اكتمل استرداد جزء من المقررات فقط. راجع الحالة.' : (results[0]?.error ?? 'تعذّر الاسترداد'),
      total_refunded: total, currency: selected[0].currency, results,
    },
  };
}
