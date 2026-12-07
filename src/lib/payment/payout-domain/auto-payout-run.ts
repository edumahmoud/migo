/**
 * Fully automatic payout for one teacher (no admin click).
 *
 * Safety is enforced at the payout-METHOD level instead of per transfer:
 * the teacher's default method must be active and admin-verified (the admin
 * verifies once, seeing the recipient name). Everything else is checked here:
 *   - teacher toggle ON and AUTO_PAYOUT_FEATURE_ENABLED + Paymob credentials
 *   - amount = teacher share (net of platform commission), computed server-side
 *   - per-transfer cap (PAYMOB_PAYOUT_AUTO_MAX_EGP, default 10000 EGP):
 *     anything above it is NOT sent automatically
 *   - idempotent: same set of ledger entries = same payout, never sent twice
 *   - audit log rows come from the payout service for every state change
 * Failed payouts keep their ledger entries linked and show a Retry button.
 */

import { supabaseServer } from '@/lib/supabase-server';
import { generateTransactionCode } from '@/lib/payment/utils';
import { isAutoPayoutLive } from './adapters/paymob-payout-config';
import { buildAutoPayoutPreview } from './auto-payout-preview';

export type AutoPayoutOutcome =
  | { status: 'skipped'; reason: string; issues?: string[] }
  | { status: 'already'; payoutId: string; payoutStatus: string; amount: number }
  | { status: 'sent'; payoutId: string; payoutStatus: string; amount: number }
  | { status: 'error'; error: string };

export function autoPayoutCapEgp(): number {
  const n = Number(process.env.PAYMOB_PAYOUT_AUTO_MAX_EGP ?? '');
  return Number.isFinite(n) && n > 0 ? n : 10000;
}

export async function runAutoPayout(teacherId: string, actorId: string): Promise<AutoPayoutOutcome> {
  if (!isAutoPayoutLive()) return { status: 'skipped', reason: 'feature_off' };

  const { data: row } = await supabaseServer
    .from('users')
    .select('auto_payout_enabled')
    .eq('id', teacherId)
    .maybeSingle();
  if ((row as { auto_payout_enabled: boolean | null } | null)?.auto_payout_enabled !== true) {
    return { status: 'skipped', reason: 'toggle_off' };
  }

  const preview = await buildAutoPayoutPreview(teacherId);
  if (!preview.ok || !preview.methodId || !preview.idempotencyKey) {
    return { status: 'skipped', reason: 'not_eligible', issues: preview.issues };
  }
  if (preview.amount > autoPayoutCapEgp()) {
    return {
      status: 'skipped',
      reason: 'above_cap',
      issues: [`المبلغ ${preview.amount.toFixed(2)} يتجاوز حد التحويل التلقائي (${autoPayoutCapEgp()} جنيه). سوِّه يدوياً.`],
    };
  }

  const repo = await import('./repository');
  const svc = await import('./service');
  try {
    const existing = await repo.getPayoutByIdempotencyKey(preview.idempotencyKey);
    if (existing && existing.status !== 'pending' && existing.status !== 'failed') {
      return { status: 'already', payoutId: existing.id, payoutStatus: existing.status, amount: preview.amount };
    }
    // A failed payout is retried only by an admin (clear failed state, Retry button).
    if (existing && existing.status === 'failed') {
      return { status: 'skipped', reason: 'failed_needs_retry', issues: ['يوجد تحويل فاشل لنفس الرصيد، أعد المحاولة من صفحة التحويلات'] };
    }

    let payoutId = existing?.id;
    if (!payoutId) {
      try {
        payoutId = (
          await svc.initiatePayout({
            teacherId,
            payoutMethodId: preview.methodId,
            amount: preview.amount,
            currency: 'EGP',
            idempotencyKey: preview.idempotencyKey,
            internalReference: generateTransactionCode(),
            initiatedBy: actorId,
            ledgerEntryIds: preview.ledgerEntryIds,
            requireVerifiedMethod: true,
          })
        ).payoutId;
      } catch (err) {
        // Lost a race with another run (unique key / ledger link): leave it to that run.
        return { status: 'error', error: err instanceof Error ? err.message : 'initiate_failed' };
      }
    }

    // The linked ledger rows must add up to the amount being sent plus what the
    // payout withholds for the teacher's debts.
    const [links, payoutRow] = await Promise.all([repo.getPayoutLedgerEntries(payoutId), repo.getPayoutById(payoutId)]);
    const linkedSum = Math.round(links.reduce((a, l) => a + Number((l as { amount_settled: number }).amount_settled), 0) * 100) / 100;
    const row = payoutRow as { amount: number | string; withheld_amount?: number | string | null } | null;
    const expectedSum = row ? Number(row.amount) + Number(row.withheld_amount ?? 0) : 0;
    if (!row || Math.abs(linkedSum - expectedSum) > 0.004) {
      try { await svc.cancelPayout(payoutId, actorId); } catch { /* keep going */ }
      return { status: 'error', error: 'ledger_link_mismatch' };
    }

    const res = await svc.executePayout(payoutId, actorId);
    return { status: 'sent', payoutId, payoutStatus: res.status, amount: preview.amount };
  } catch (err) {
    return { status: 'error', error: err instanceof Error ? err.message : 'unknown' };
  }
}

/** Run for every teacher with the toggle on. Safe to call often (idempotent). */
export async function sweepAutoPayouts(actorId: string): Promise<{ checked: number; sent: number }> {
  if (!isAutoPayoutLive()) return { checked: 0, sent: 0 };
  const { data } = await supabaseServer
    .from('users')
    .select('id')
    .eq('auto_payout_enabled', true)
    .limit(200);
  let sent = 0;
  const rows = (data ?? []) as Array<{ id: string }>;
  for (const r of rows) {
    const out = await runAutoPayout(r.id, actorId);
    if (out.status === 'sent') sent++;
  }
  return { checked: rows.length, sent };
}
