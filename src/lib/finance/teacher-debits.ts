/**
 * Teacher debits — the gateway fee a teacher bears when he refunds a course.
 *
 * A teacher-initiated refund returns the student's money, reverses the teacher's
 * share and puts the payment gateway fee on the teacher. If the share was never
 * settled there is nothing to withhold, so the fee becomes a debt: it is deducted
 * from the next payouts and carried forward until it is cleared.
 *
 * One row per refund (`teacher_debits.refund_id` is UNIQUE), so re-running the
 * refund path can never book the same fee twice.
 *
 * Sources of truth:
 *  - the amount owed comes from the refund row (teacher_part − the share part);
 *  - what is still owed is `amount − applied_amount` on open rows;
 *  - payouts read the same rows, so the card and the payout cannot disagree.
 */
import { supabaseServer } from '@/lib/supabase-server';

export const toCents = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);
export const fromCents = (c: number): number => Math.round(c) / 100;

/**
 * Pure: the fee a teacher bears on one refund.
 * `teacherPart` is what the refund took from him; `sharePortion` is his share of
 * the refunded amount. Anything above the share is the gateway fee he carried.
 */
export function feeBorneByTeacher(teacherPart: number, sharePortion: number): number {
  const fee = toCents(teacherPart) - toCents(sharePortion);
  return fee > 0 ? fee : 0;
}

export interface DebitSlice {
  id: string;
  amountCents: number;
  remainingCents: number;
}

export interface DebitApplication {
  id: string;
  appliedCents: number;
  /** True when this debit is fully cleared after the application. */
  cleared: boolean;
}

/** Pure: spread a payout over open debits, oldest first. */
export function applyDebitsFifo(debits: DebitSlice[], budgetCents: number): DebitApplication[] {
  let left = Math.max(0, budgetCents);
  const out: DebitApplication[] = [];
  for (const debit of debits) {
    if (left <= 0) break;
    const applied = Math.min(debit.remainingCents, left);
    if (applied <= 0) continue;
    left -= applied;
    out.push({ id: debit.id, appliedCents: applied, cleared: applied >= debit.remainingCents });
  }
  return out;
}

/** Book the fee of a completed refund as a debit. Idempotent by refund_id. */
export async function recordRefundDebit(refundId: string): Promise<{ created: boolean; amount?: number }> {
  const { data: refund, error } = await supabaseServer
    .from('refunds')
    .select('id, teacher_id, ledger_id, amount, teacher_part, gateway_fee, status, currency, initiated_by, teacher_was_settled')
    .eq('id', refundId)
    .maybeSingle();
  if (error || !refund) {
    if (error) console.warn('[teacher-debits] refund lookup failed:', error.message);
    return { created: false };
  }
  const r = refund as {
    id: string; teacher_id: string; ledger_id: string; amount: number; teacher_part: number;
    gateway_fee: number; status: string; currency: string | null; teacher_was_settled: boolean | null;
  };
  if (r.status !== 'completed') return { created: false };

  const { data: ledger } = await supabaseServer
    .from('financial_ledger')
    .select('gross_amount, teacher_share')
    .eq('id', r.ledger_id)
    .maybeSingle();
  if (!ledger) return { created: false };
  const l = ledger as { gross_amount: number; teacher_share: number };

  const grossC = toCents(l.gross_amount);
  const sharePortionC = grossC > 0
    ? Math.round(toCents(l.teacher_share) * toCents(r.amount) / grossC)
    : 0;
  const feeC = feeBorneByTeacher(r.teacher_part, fromCents(sharePortionC));
  // When the share had already been paid out, the money is gone: the whole
  // teacher_part has to come back from the next settlement, not just the fee.
  const settledShareC = r.teacher_was_settled === true ? toCents(r.teacher_part) : 0;
  const owedC = Math.max(feeC, settledShareC);
  if (owedC <= 0) return { created: false };

  const { error: insErr } = await supabaseServer.from('teacher_debits').insert({
    teacher_id: r.teacher_id,
    refund_id: r.id,
    currency: r.currency ?? 'EGP',
    amount: fromCents(owedC),
    reason: settledShareC > 0 ? 'settled_share_on_refund' : 'gateway_fee_on_teacher_refund',
  });
  if (insErr) {
    if (insErr.code === '23505') return { created: false }; // already booked
    console.warn('[teacher-debits] insert failed:', insErr.message);
    return { created: false };
  }
  return { created: true, amount: fromCents(owedC) };
}

/** What the teacher still owes, in cents (open rows only). */
export async function getOpenDebitCents(teacherId: string, currency = 'EGP'): Promise<number> {
  const { data, error } = await supabaseServer
    .from('teacher_debits')
    .select('amount, applied_amount')
    .eq('teacher_id', teacherId)
    .eq('currency', currency)
    .eq('status', 'open');
  if (error || !data) {
    if (error) console.warn('[teacher-debits] balance read failed:', error.message);
    return 0;
  }
  return (data as Array<{ amount: number | string; applied_amount: number | string }>)
    .reduce((sum, d) => sum + toCents(d.amount) - toCents(d.applied_amount), 0);
}

export interface OpenDebitRow {
  id: string;
  amountCents: number;
  remainingCents: number;
  /** 'gateway_fee_on_teacher_refund' | 'settled_share_on_refund', or a newer reason. */
  reason: string | null;
  refundId: string | null;
  createdAt: string | null;
}

export interface OpenDebitBreakdown {
  totalCents: number;
  /** Gateway fees the teacher carried on refunds. */
  feeCents: number;
  /** A share he had already been paid, which a refund now takes back. */
  refundCents: number;
  rows: OpenDebitRow[];
}

/**
 * What the teacher owes, split by why. Same rows `getOpenDebitCents` sums, so
 * the card, the statement and the payout can never disagree.
 */
export async function getOpenDebitBreakdown(teacherId: string, currency = 'EGP'): Promise<OpenDebitBreakdown> {
  const empty: OpenDebitBreakdown = { totalCents: 0, feeCents: 0, refundCents: 0, rows: [] };
  const { data, error } = await supabaseServer
    .from('teacher_debits')
    .select('id, amount, applied_amount, reason, refund_id, created_at')
    .eq('teacher_id', teacherId)
    .eq('currency', currency)
    .eq('status', 'open')
    .order('created_at', { ascending: true });
  if (error || !data) {
    if (error) console.warn('[teacher-debits] breakdown read failed:', error.message);
    return empty;
  }
  const rows: OpenDebitRow[] = (data as Array<{
    id: string; amount: number | string | null; applied_amount: number | string | null;
    reason: string | null; refund_id: string | null; created_at: string | null;
  }>)
    .map((d) => ({
      id: d.id,
      amountCents: toCents(d.amount),
      remainingCents: toCents(d.amount) - toCents(d.applied_amount),
      reason: d.reason,
      refundId: d.refund_id,
      createdAt: d.created_at,
    }))
    .filter((r) => r.remainingCents > 0);
  const totalCents = rows.reduce((sum, r) => sum + r.remainingCents, 0);
  const refundCents = rows
    .filter((r) => r.reason === 'settled_share_on_refund')
    .reduce((sum, r) => sum + r.remainingCents, 0);
  return { totalCents, feeCents: totalCents - refundCents, refundCents, rows };
}

/** Open debits, oldest first — the order payouts settle them in. */
async function listOpenDebits(teacherId: string, currency: string): Promise<DebitSlice[]> {
  const { data, error } = await supabaseServer
    .from('teacher_debits')
    .select('id, amount, applied_amount')
    .eq('teacher_id', teacherId)
    .eq('currency', currency)
    .eq('status', 'open')
    .order('created_at', { ascending: true });
  if (error || !data) return [];
  return (data as Array<{ id: string; amount: number | string; applied_amount: number | string }>)
    .map((d) => ({
      id: d.id,
      amountCents: toCents(d.amount),
      remainingCents: toCents(d.amount) - toCents(d.applied_amount),
    }))
    .filter((d) => d.remainingCents > 0);
}

/**
 * Settle open debits with a completed payout's amount.
 * Returns the amount actually applied; the caller keeps the rest untouched, so a
 * payout smaller than the debt leaves the remainder open for the next one.
 */
export async function applyDebitsFromPayout(input: {
  teacherId: string;
  currency: string;
  payoutCents: number;
}): Promise<{ appliedCents: number; cleared: number }> {
  const open = await listOpenDebits(input.teacherId, input.currency);
  const plan = applyDebitsFifo(open, input.payoutCents);
  let applied = 0;
  let cleared = 0;
  const now = new Date().toISOString();
  for (const step of plan) {
    const slice = open.find((d) => d.id === step.id);
    if (!slice) continue;
    const alreadyC = slice.amountCents - slice.remainingCents;
    const appliedC = alreadyC + step.appliedCents;
    const amountC = slice.amountCents;
    const { error } = await supabaseServer
      .from('teacher_debits')
      .update({
        applied_amount: fromCents(appliedC),
        status: appliedC >= amountC ? 'settled' : 'open',
        updated_at: now,
      })
      .eq('id', step.id);
    if (error) {
      console.warn('[teacher-debits] apply failed:', error.message);
      continue;
    }
    applied += step.appliedCents;
    if (step.appliedCents >= slice.remainingCents) cleared += 1;
  }
  return { appliedCents: applied, cleared };
}
