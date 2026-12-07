/**
 * Payout Repository — Phase 13 Step A
 *
 * The ONLY layer that touches the teacher_payouts +
 * teacher_payout_ledger_entries + teacher_payout_audit_log tables.
 *
 * All queries use supabaseServer (service role) which bypasses RLS.
 * Authorization is enforced at the API layer via requireAdmin/requireTeacher.
 *
 * DB invariants (from v82 migration) are enforced by triggers:
 *   - check_payout_method_ownership() — payout_method_id belongs to teacher_id
 *   - check_payout_ledger_integrity() — teacher/currency/amount + advisory lock
 *   - protect_payout_immutability() — snapshot+amount immutable, status lifecycle, completion
 */

import { refundWindowCutoffIso } from '@/lib/finance/refund-window';
import { supabaseServer } from '@/lib/supabase-server';
import { applyDebitsFromPayout, getOpenDebitCents, toCents } from '@/lib/finance/teacher-debits';
import type { PayoutRecord, PayoutLedgerEntry, PayoutAuditEvent } from './types';
import { netShareAfterRefunds } from '@/lib/finance/payout-netting';

// ─── Types ───
export interface CreatePayoutInput {
  teacherId: string;
  payoutMethodId: string;
  payoutMethodType: 'wallet' | 'bank_account' | 'bank_card' | 'instapay';
  payoutMethodDisplayLabel: string;
  payoutMethodMasked: string;
  amount: number;
  /**
   * The part of the settled ledger that pays off the teacher's open debts
   * instead of being transferred. `amount` stays the money that actually
   * moves; the ledger consumed by this payout is `amount + withheldAmount`.
   */
  withheldAmount?: number;
  currency: string;
  idempotencyKey: string;
  internalReference: string;
  initiatedBy: string;
}

export interface ListPayoutsOptions {
  page?: number;
  pageSize?: number;
  status?: string;
  teacherId?: string;
  fromDate?: string;
  toDate?: string;
}

// ─── Write: Create Payout ───
export async function createPayout(
  input: CreatePayoutInput
): Promise<{ id: string }> {
  const { data, error } = await supabaseServer
    .from('teacher_payouts')
    .insert({
      teacher_id: input.teacherId,
      payout_method_id: input.payoutMethodId,
      payout_method_type: input.payoutMethodType,
      payout_method_display_label: input.payoutMethodDisplayLabel,
      payout_method_masked: input.payoutMethodMasked,
      amount: input.amount,
      withheld_amount: input.withheldAmount ?? 0,
      currency: input.currency,
      status: 'pending',      idempotency_key: input.idempotencyKey,
      internal_reference: input.internalReference,
      initiated_by: /^[0-9a-f-]{36}$/i.test(input.initiatedBy) ? input.initiatedBy : null, // system runs have no user id
    })
    .select('id')
    .single();

  if (error) {
    if (error.code === '23505') {
      throw new Error('duplicate_payout');
    }
    throw new Error(`create_payout_failed: ${error.message}`);
  }

  const payoutId = (data as { id: string }).id;

  await writeAuditLog({
    payoutId,
    teacherId: input.teacherId,
    event: 'payout.created',
    actorId: input.initiatedBy,
    details: { amount: input.amount, currency: input.currency, method_type: input.payoutMethodType },
  });

  return { id: payoutId };
}

// ─── Write: Link Ledger Entry ───
export async function linkLedgerEntry(
  payoutId: string,
  ledgerId: string,
  teacherId: string,
  amountSettled: number,
  currency: string
): Promise<void> {
  const { error } = await supabaseServer
    .from('teacher_payout_ledger_entries')
    .insert({
      payout_id: payoutId,
      ledger_id: ledgerId,
      teacher_id: teacherId,
      amount_settled: amountSettled,
      currency,
    });

  if (error) {
    if (error.code === '23505') {
      throw new Error('ledger_already_linked');
    }
    throw new Error(`link_ledger_failed: ${error.message}`);
  }
}

// ─── Read: what the teacher still owes in refund fees ───
export async function getTeacherOpenDebitCents(teacherId: string, currency: string): Promise<number> {
  return getOpenDebitCents(teacherId, currency);
}

// ─── Write: Update Payout Status ───
export async function updatePayoutStatus(
  payoutId: string,
  newStatus: string
): Promise<boolean> {
  const { error, count } = await supabaseServer
    .from('teacher_payouts')
    .update({
      status: newStatus,
      updated_at: new Date().toISOString(),
      ...(newStatus === 'completed' ? { executed_at: new Date().toISOString() } : {}),
      ...(newStatus === 'failed' ? {} : {}),
    })
    .eq('id', payoutId);

  if (error) {
    throw new Error(`update_status_failed: ${error.message}`);
  }

  // A completed payout clears the teacher's open refund-fee debits, oldest
  // first. The remainder (if the payout is smaller) stays open for the next one.
  if (newStatus === 'completed') {
    try {
      const { data: payout } = await supabaseServer
        .from('teacher_payouts')
        .select('teacher_id, currency, amount, withheld_amount')
        .eq('id', payoutId)
        .maybeSingle();
      const p = payout as { teacher_id: string; currency: string | null; amount: number | string; withheld_amount: number | string | null } | null;
      if (p) {
        // The withheld part is what this payout already took off the transfer to
        // pay the debts; the rest of the amount is the teacher's money.
        const withheldCents = toCents(p.withheld_amount ?? 0);
        await applyDebitsFromPayout({
          teacherId: p.teacher_id,
          currency: p.currency ?? 'EGP',
          payoutCents: withheldCents > 0 ? withheldCents : toCents(p.amount),
        });
      }
    } catch (e) {
      console.warn('[payout] debit settlement failed (non-fatal):', e instanceof Error ? e.message : e);
    }
  }

  return true;
}

// ─── Write: Atomically claim a payout for execution ───
// Moves status `from` → 'processing' only if the row is STILL in `from`.
// Returns false when another request already claimed it (prevents two
// concurrent executes from both sending money).
export async function claimPayoutForExecution(
  payoutId: string,
  from: 'pending' | 'failed',
  to: 'pending' | 'processing' = 'processing',
): Promise<boolean> {
  const { data, error } = await supabaseServer
    .from('teacher_payouts')
    .update({ status: to, updated_at: new Date().toISOString() })
    .eq('id', payoutId)
    .eq('status', from)
    .select('id');
  if (error) {
    throw new Error(`claim_payout_failed: ${error.message}`);
  }
  return Array.isArray(data) && data.length === 1;
}

// ─── Write: Update Provider Reference ───
export async function updatePayoutProviderReference(
  payoutId: string,
  providerReference: string
): Promise<void> {
  const { error } = await supabaseServer
    .from('teacher_payouts')
    .update({
      provider_reference: providerReference,
      updated_at: new Date().toISOString(),
    })
    .eq('id', payoutId);

  if (error) {
    throw new Error(`update_provider_ref_failed: ${error.message}`);
  }
}

// ─── Write: Set Failure Info ───
export async function setPayoutFailure(
  payoutId: string,
  failureReason: string
): Promise<void> {
  const { error } = await supabaseServer
    .from('teacher_payouts')
    .update({
      status: 'failed',
      failure_reason: failureReason,
      updated_at: new Date().toISOString(),
    })
    .eq('id', payoutId)
    .neq('status', 'completed'); // can't fail a completed payout

  if (error) {
    throw new Error(`set_failure_failed: ${error.message}`);
  }
}

// ─── Read: Get Payout by ID ───
export async function getPayoutById(payoutId: string): Promise<PayoutRecord | null> {
  const { data, error } = await supabaseServer
    .from('teacher_payouts')
    .select('*')
    .eq('id', payoutId)
    .maybeSingle();

  if (error || !data) return null;
  return data as unknown as PayoutRecord;
}

// ─── Read: Get Payout by Idempotency Key ───
export async function getPayoutByIdempotencyKey(key: string): Promise<PayoutRecord | null> {
  const { data, error } = await supabaseServer
    .from('teacher_payouts')
    .select('*')
    .eq('idempotency_key', key)
    .maybeSingle();

  if (error || !data) return null;
  return data as unknown as PayoutRecord;
}

// ─── Read: Get Linked Ledger Entries ───
export async function getPayoutLedgerEntries(payoutId: string): Promise<PayoutLedgerEntry[]> {
  const { data, error } = await supabaseServer
    .from('teacher_payout_ledger_entries')
    .select('*')
    .eq('payout_id', payoutId)
    .order('settled_at', { ascending: true });

  if (error || !data) return [];
  return data as unknown as PayoutLedgerEntry[];
}

/**
 * Net a sale's teacher share against its completed refunds, so a payout can
 * never pay for a part a student already got back. Entries left at zero are
 * dropped: there is nothing to settle.
 */
export async function netCompletedRefunds<T extends { id: string; teacher_share: unknown; gross_amount?: unknown }>(
  rows: T[],
): Promise<T[]> {
  if (rows.length === 0) return rows;
  const { data } = await supabaseServer
    .from('refunds')
    .select('ledger_id, amount')
    .in('ledger_id', rows.map((r) => r.id))
    .eq('status', 'completed');
  const refundsByLedger = new Map<string, number[]>();
  for (const r of (data ?? []) as Array<{ ledger_id: string; amount: unknown }>) {
    const list = refundsByLedger.get(r.ledger_id) ?? [];
    list.push(Number(r.amount));
    refundsByLedger.set(r.ledger_id, list);
  }
  const out: T[] = [];
  for (const row of rows) {
    const amounts = refundsByLedger.get(row.id);
    if (!amounts || amounts.length === 0) { out.push(row); continue; }
    const net = netShareAfterRefunds(Number(row.teacher_share ?? 0), Number(row.gross_amount ?? 0), amounts);
    if (net <= 0) continue;
    out.push({ ...row, teacher_share: net });
  }
  return out;
}

// ─── Read: Get Eligible Ledger Entries for Teacher ───
export async function getEligibleLedgerEntries(teacherId: string): Promise<any[]> {
  // financial_ledger entries with status='paid' that are NOT linked to any payout
  const { data, error } = await supabaseServer
    .from('financial_ledger')
    .select(`
      id, order_id, student_id, subject_id, teacher_id, gateway_id,
      currency, gross_amount, platform_share, teacher_share, gateway_fee,
      net_amount, commission_rate, status, created_at
    `)
    .eq('teacher_id', teacherId)
    .eq('status', 'paid')
    // shares stay pending until the refund window has passed
    .lte('created_at', await refundWindowCutoffIso())
    .order('created_at', { ascending: false })
    .limit(500);

  if (error || !data) return [];

  // Filter out already-linked entries
  const rows = data as any[];
  if (rows.length === 0) return [];

  const ledgerIds = rows.map(r => r.id);
  const { data: linked } = await supabaseServer
    .from('teacher_payout_ledger_entries')
    .select('ledger_id')
    .in('ledger_id', ledgerIds);

  const linkedSet = new Set((linked ?? []).map((l: any) => l.ledger_id));
  // A partial refund keeps the ledger row 'paid'; its refunded share is not payable.
  return netCompletedRefunds(rows.filter(r => !linkedSet.has(r.id)));
}

/**
 * Ledger entries that are paid but still inside the refund window: their shares
 * are in the statement and not yet payable. Shown to the teacher as the held
 * amount, and taken out of the statement/payout comparison.
 */
export async function getPendingWindowLedgerEntries(teacherId: string): Promise<any[]> {
  const { data, error } = await supabaseServer
    .from('financial_ledger')
    .select('id, teacher_share, gross_amount, currency, created_at')
    .eq('teacher_id', teacherId)
    .eq('status', 'paid')
    .gt('created_at', await refundWindowCutoffIso())
    .order('created_at', { ascending: false })
    .limit(500);

  if (error || !data) return [];
  const rows = data as any[];
  if (rows.length === 0) return [];

  const ledgerIds = rows.map((r) => r.id);
  const { data: linked } = await supabaseServer
    .from('teacher_payout_ledger_entries')
    .select('ledger_id')
    .in('ledger_id', ledgerIds);
  const linkedSet = new Set((linked ?? []).map((l: any) => l.ledger_id));
  // Held amount is the net share too: a refunded part is not held, it is gone.
  return netCompletedRefunds(rows.filter((r) => !linkedSet.has(r.id)));
}

// ─── Read: List Payouts (Admin) ───
export async function listAllPayouts(options: ListPayoutsOptions = {}): Promise<{
  data: PayoutRecord[];
  total: number;
}> {
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 25;
  const from = (page - 1) * pageSize;
  const to = page * pageSize - 1;

  let query = supabaseServer
    .from('teacher_payouts')
    .select('*', { count: 'exact' })
    .order('created_at', { ascending: false })
    .range(from, to);

  if (options.status) query = query.eq('status', options.status);
  if (options.teacherId) query = query.eq('teacher_id', options.teacherId);
  if (options.fromDate) query = query.gte('created_at', options.fromDate);
  if (options.toDate) query = query.lte('created_at', options.toDate);

  const { data, count, error } = await query;

  if (error) {
    throw new Error(`list_payouts_failed: ${error.message}`);
  }

  return {
    data: (data ?? []) as unknown as PayoutRecord[],
    total: count ?? 0,
  };
}

// ─── Read: List Payouts (Teacher — scoped) ───
export async function listPayoutsByTeacher(
  teacherId: string,
  options: ListPayoutsOptions = {}
): Promise<{ data: PayoutRecord[]; total: number }> {
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? 25;
  const from = (page - 1) * pageSize;
  const to = page * pageSize - 1;

  let query = supabaseServer
    .from('teacher_payouts')
    .select('*', { count: 'exact' })
    .eq('teacher_id', teacherId)
    .order('created_at', { ascending: false })
    .range(from, to);

  if (options.status) query = query.eq('status', options.status);

  const { data, count, error } = await query;

  if (error) {
    throw new Error(`list_teacher_payouts_failed: ${error.message}`);
  }

  return {
    data: (data ?? []) as unknown as PayoutRecord[],
    total: count ?? 0,
  };
}

// ─── Write: Audit Log ───
export async function writeAuditLog(entry: {
  payoutId: string;
  teacherId: string;
  event: PayoutAuditEvent;
  actorId: string;
  details: Record<string, unknown>;
}): Promise<void> {
  try {
    await supabaseServer.from('teacher_payout_audit_log').insert({
      payout_id: entry.payoutId,
      teacher_id: entry.teacherId,
      event: entry.event,
      actor_id: entry.actorId,
      details: entry.details,
    });
  } catch (err) {
    console.error('[payout-repository] audit log write failed:', err);
  }
}

// ─── Read: Get Audit Log ───
export async function getAuditLog(payoutId: string): Promise<any[]> {
  const { data, error } = await supabaseServer
    .from('teacher_payout_audit_log')
    .select('*')
    .eq('payout_id', payoutId)
    .order('created_at', { ascending: true });

  if (error || !data) return [];
  return data;
}

// ─── Read: Get Payout by Provider Reference ───
export async function getPayoutByProviderReference(ref: string): Promise<PayoutRecord | null> {
  const { data, error } = await supabaseServer
    .from('teacher_payouts')
    .select('*')
    .eq('provider_reference', ref)
    .maybeSingle();

  if (error || !data) return null;
  return data as unknown as PayoutRecord;
}
