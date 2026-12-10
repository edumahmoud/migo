import { paymobTransactionIdFromReference } from '@/lib/payment/utils';
import { supabaseServer } from '@/lib/supabase-server';
import { displayGatewayReference } from '@/lib/payment/display-reference';
import { syncRefundStatusByRefund } from '@/lib/finance/refund-status';

export type RefundTeacherState =
  | 'not_paid_yet'        // teacher had not been paid: removed from what they are owed
  | 'pending_deduction'   // teacher was paid: whole part still to be taken from next payouts
  | 'partly_deducted'
  | 'deducted';

export interface RefundRow {
  id: string;
  created_at: string;
  completed_at: string | null;
  status: 'pending' | 'completed' | 'failed';
  mode: 'gateway' | 'manual';
  amount: number;
  currency: string;
  teacher_part: number;
  platform_part: number;
  gateway_fee: number;
  /**
   * The part of `gateway_fee` this teacher bears (0 when the platform bore it:
   * an admin/superadmin refund). Booked as a `teacher_debits` row, which is what
   * the payout layer deducts — never a second charge on top of `teacher_part`.
   */
  teacher_fee: number;
  /** Of `teacher_fee`, what is still open (not deducted from a payout yet). */
  teacher_fee_remaining: number;
  teacher_was_settled: boolean;
  teacher_recovered: number;
  teacher_remaining: number;
  teacher_state: RefundTeacherState;
  reason: string | null;
  student_name: string | null;
  teacher_name: string | null;
  subject_name: string | null;
  /** The course's join code — shown next to the name everywhere a refund is listed. */
  subject_code: string | null;
  order_id: string | null;
  order_code: string | null;
  /** The gateway transaction number the student sees on their receipt (search key). */
  tx_code: string | null;
  /**
   * The gateway's own refund reference (`refunds.provider_refund_id`) — the id that
   * appears in the provider's dashboard for the money that went back. Null while the
   * refund is still pending, or for a manual refund that never touched a gateway.
   */
  provider_refund_id: string | null;
  error_message: string | null;
}

const COLS = 'id, created_at, completed_at, status, mode, amount, currency, teacher_part, platform_part, gateway_fee, teacher_was_settled, teacher_recovered, reason, error_message, student_id, teacher_id, subject_id, order_id, provider_refund_id';

type Raw = Record<string, unknown> & { student_id: string; teacher_id: string; subject_id: string; order_id: string | null };

function num(v: unknown): number { return Math.round(Number(v ?? 0) * 100) / 100; }

export function teacherStateOf(r: { teacher_was_settled: boolean; teacher_part: number; teacher_recovered: number }): RefundTeacherState {
  if (!r.teacher_was_settled) return 'not_paid_yet';
  if (r.teacher_recovered <= 0) return 'pending_deduction';
  return r.teacher_recovered >= r.teacher_part ? 'deducted' : 'partly_deducted';
}

/** List refunds. teacherId limits to one teacher; includeNames adds teacher_name. */
export async function listRefunds(opts: { teacherId?: string; limit?: number }): Promise<RefundRow[]> {
  let q = supabaseServer.from('refunds').select(COLS).in('status', ['completed', 'pending']).order('created_at', { ascending: false }).limit(opts.limit ?? 200);
  if (opts.teacherId) q = q.eq('teacher_id', opts.teacherId);
  const { data } = await q;
  const rows = (data ?? []) as unknown as Raw[];
  if (rows.length === 0) return [];

  const uniq = (k: 'student_id' | 'teacher_id' | 'subject_id' | 'order_id') =>
    Array.from(new Set(rows.map((r) => r[k]).filter(Boolean) as string[]));
  const userIds = Array.from(new Set([...uniq('student_id'), ...uniq('teacher_id')]));
  const [{ data: users }, { data: subjects }, { data: orders }] = await Promise.all([
    supabaseServer.from('users').select('id, name').in('id', userIds),
    supabaseServer.from('subjects').select('id, name, join_code').in('id', uniq('subject_id')),
    supabaseServer.from('orders').select('id, provider_order_ref').in('id', uniq('order_id')),
  ]);
  const uName = new Map(((users ?? []) as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const sName = new Map(((subjects ?? []) as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const sCode = new Map(((subjects ?? []) as { id: string; join_code?: string | null }[]).map((u) => [u.id, u.join_code ?? null]));
  const oCode = new Map(((orders ?? []) as { id: string; provider_order_ref?: string | number | null }[]).map((o) => [o.id, o.provider_order_ref != null ? String(o.provider_order_ref) : null]));

  // The transaction number the student reads off their receipt: the numeric head of the
  // paid payment row's provider_payment_id, else the order's own provider reference.
  const paidOrders = uniq('order_id');
  const { data: paidRows } = paidOrders.length
    ? await supabaseServer
        .from('payments')
        .select('order_id, provider_payment_id, created_at')
        .in('order_id', paidOrders)
        .eq('status', 'paid')
        .order('created_at', { ascending: false })
    : { data: [] as Array<{ order_id: string; provider_payment_id: string | null }> };
  const txByOrder = new Map<string, string>();
  for (const p of (paidRows ?? []) as Array<{ order_id: string; provider_payment_id: string | null }>) {
    if (txByOrder.has(p.order_id)) continue; // newest first
    const shown = displayGatewayReference(p.provider_payment_id);
    if (!shown) continue;
    txByOrder.set(p.order_id, shown);
  }

  // The gateway fee a teacher bears on each refund lives on `teacher_debits` —
  // the rows payouts deduct from. No row means the platform bore the fee.
  const feeById = new Map<string, { amount: number; remaining: number }>();
  const { data: debits } = await supabaseServer
    .from('teacher_debits')
    .select('refund_id, amount, applied_amount, status')
    .in('refund_id', rows.map((r) => r.id));
  for (const d of (debits ?? []) as { refund_id: string; amount: number | string | null; applied_amount: number | string | null; status: string }[]) {
    const amount = num(d.amount);
    const remaining = d.status === 'open' ? Math.max(0, amount - num(d.applied_amount)) : 0;
    feeById.set(d.refund_id, { amount, remaining });
  }

  return rows.map((r) => {
    const teacher_part = num(r.teacher_part);
    const teacher_recovered = num(r.teacher_recovered);
    const teacher_was_settled = !!r.teacher_was_settled;
    return {
      id: r.id as string,
      created_at: r.created_at as string,
      completed_at: (r.completed_at as string | null) ?? null,
      status: r.status as RefundRow['status'],
      mode: r.mode as RefundRow['mode'],
      amount: num(r.amount),
      currency: (r.currency as string) ?? 'EGP',
      teacher_part,
      platform_part: num(r.platform_part),
      gateway_fee: num(r.gateway_fee),
      teacher_fee: feeById.get(r.id as string)?.amount ?? 0,
      teacher_fee_remaining: feeById.get(r.id as string)?.remaining ?? 0,
      teacher_was_settled,
      teacher_recovered,
      teacher_remaining: teacher_was_settled ? Math.max(0, num(teacher_part - teacher_recovered)) : 0,
      teacher_state: teacherStateOf({ teacher_was_settled, teacher_part, teacher_recovered }),
      reason: (r.reason as string | null) ?? null,
      student_name: uName.get(r.student_id) ?? null,
      teacher_name: uName.get(r.teacher_id) ?? null,
      subject_name: sName.get(r.subject_id) ?? null,
      subject_code: sCode.get(r.subject_id) ?? null,
      order_id: (r.order_id as string | null) ?? null,
      order_code: r.order_id ? oCode.get(r.order_id) ?? null : null,
      tx_code: r.order_id ? txByOrder.get(r.order_id) ?? (oCode.get(r.order_id) ?? null) : null,
      provider_refund_id: (r.provider_refund_id as string | null) ?? null,
      error_message: (r.error_message as string | null) ?? null,
    };
  });
}

// ─── Paymob refund events (webhook) ───

export type RefundEventOutcome =
  | 'confirmed'            // matches a refund we already booked
  | 'matched_pending'      // arrived before we saved the refund id; linked to our pending refund
  | 'recorded_external'    // refund made in the Paymob dashboard; booked here
  | 'duplicate'            // already booked
  | 'needs_review'         // cannot be matched safely; an admin must look
  | 'ignored';

function toMoney(cents: number): number { return Math.round(cents) / 100; }

/**
 * Reconcile a verified Paymob refund callback with the refunds ledger.
 * Safe to call any number of times for the same event (late or duplicate):
 * a refund transaction id is booked at most once (unique index on provider_refund_id).
 */
export async function reconcileRefundEvent(evt: {
  refundTxnId?: string;
  parentTxnId?: string;
  succeeded: boolean;
  amountCents?: number;
}): Promise<{ outcome: RefundEventOutcome; refund_id?: string }> {
  const now = new Date().toISOString();
  if (!evt.refundTxnId || !evt.parentTxnId || !evt.succeeded || !evt.amountCents || evt.amountCents <= 0) {
    return { outcome: 'ignored' };
  }

  // 1. Already booked (we made it, or an earlier callback did).
  const { data: known } = await supabaseServer
    .from('refunds').select('id, webhook_confirmed_at').eq('provider_refund_id', evt.refundTxnId).maybeSingle();
  if (known) {
    const k = known as { id: string; webhook_confirmed_at: string | null };
    if (k.webhook_confirmed_at) return { outcome: 'duplicate', refund_id: k.id };
    await supabaseServer.from('refunds').update({ webhook_confirmed_at: now, updated_at: now }).eq('id', k.id);
    return { outcome: 'confirmed', refund_id: k.id };
  }

  // 2. Our own refund whose id we have not saved yet (callback beat the API response).
  const amount = toMoney(evt.amountCents);
  const { data: pend } = await supabaseServer
    .from('refunds').select('id').eq('provider_transaction_id', evt.parentTxnId).eq('status', 'pending')
    .is('provider_refund_id', null).eq('amount', amount).limit(2);
  if (pend && pend.length === 1) {
    const id = (pend[0] as { id: string }).id;
    const { error } = await supabaseServer.from('refunds')
      .update({ provider_refund_id: evt.refundTxnId, webhook_confirmed_at: now, updated_at: now }).eq('id', id);
    if (!error) return { outcome: 'matched_pending', refund_id: id };
  }

  // 3. A refund we did not start (made from the Paymob dashboard). Book it if it maps to exactly one ledger row.
  const txId = paymobTransactionIdFromReference(evt.parentTxnId);
  if (!txId) return { outcome: 'needs_review' };
  const { data: ledgers } = await supabaseServer
    .from('financial_ledger')
    .select('id, status, payment_id, order_id, student_id, subject_id, teacher_id, gateway_id, currency, gross_amount, teacher_share, gateway_fee')
    // stored as "<txId>" or "<txId>:<orderUuid>"; several orders of one checkout share a txId
    .or(`provider_payment_id.eq.${txId},provider_payment_id.like.${txId}:%`).limit(2);
  if (!ledgers || ledgers.length !== 1) return { outcome: 'needs_review' };
  const l = ledgers[0] as {
    id: string; status: string; payment_id: string; order_id: string; student_id: string; subject_id: string;
    teacher_id: string; gateway_id: string | null; currency: string; gross_amount: number; teacher_share: number; gateway_fee: number;
  };
  if (l.status !== 'paid' && l.status !== 'settled') return { outcome: 'needs_review' };

  const gross = Math.round(Number(l.gross_amount) * 100) / 100;
  const { data: prior } = await supabaseServer.from('refunds').select('amount').eq('ledger_id', l.id).in('status', ['completed', 'pending']);
  const done = Math.round(((prior ?? []) as { amount: number }[]).reduce((a, r) => a + Number(r.amount), 0) * 100) / 100;
  if (amount > Math.round((gross - done) * 100) / 100) return { outcome: 'needs_review' };

  const teacherPart = Math.round(Number(l.teacher_share) * amount / gross * 100) / 100;
  const { data: ins, error: insErr } = await supabaseServer.from('refunds').insert({
    ledger_id: l.id, payment_id: l.payment_id, order_id: l.order_id, student_id: l.student_id, subject_id: l.subject_id,
    teacher_id: l.teacher_id, gateway_id: l.gateway_id, provider_transaction_id: evt.parentTxnId,
    provider_refund_id: evt.refundTxnId, mode: 'gateway', amount, currency: l.currency,
    teacher_part: teacherPart, platform_part: Math.round((amount - teacherPart) * 100) / 100,
    gateway_fee: Math.round(Number(l.gateway_fee) * amount / gross * 100) / 100,
    status: 'pending', reason: 'refund made from the Paymob dashboard', webhook_confirmed_at: now,
  }).select('id').single();
  if (insErr || !ins) {
    // Unique index hit: a concurrent callback booked it first; or another refund is pending.
    return { outcome: insErr?.code === '23505' ? 'duplicate' : 'needs_review' };
  }
  const refundId = (ins as { id: string }).id;
  const { data: fin, error: finErr } = await supabaseServer.rpc('finalize_refund', {
    p_refund_id: refundId, p_provider_refund_id: evt.refundTxnId,
  });
  if (finErr) {
    await supabaseServer.from('refunds').update({ status: 'failed', error_message: 'تعذر تسجيل استرداد وارد من Paymob', updated_at: now }).eq('id', refundId);
    return { outcome: 'needs_review', refund_id: refundId };
  }
  try {
    await syncRefundStatusByRefund(refundId);
  } catch (e) {
    console.warn('[refund] status sync failed (non-fatal):', e instanceof Error ? e.message : e);
  }

  if ((fin as { fully_refunded?: boolean } | null)?.fully_refunded) {
    const { count } = await supabaseServer.from('financial_ledger').select('id', { count: 'exact', head: true })
      .eq('student_id', l.student_id).eq('subject_id', l.subject_id).in('status', ['paid', 'settled']).neq('id', l.id);
    if ((count ?? 0) === 0) {
      await supabaseServer.from('subject_students').update({ status: 'rejected' })
        .eq('subject_id', l.subject_id).eq('student_id', l.student_id).eq('status', 'approved');
    }
  }
  return { outcome: 'recorded_external', refund_id: refundId };
}
