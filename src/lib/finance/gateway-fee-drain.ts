/**
 * The drain for the gateway-fee queue.
 *
 * A job is written whenever an activation could not establish the fee the
 * gateway actually charged. Until now nothing ever looked at those jobs again,
 * so every such payment kept the configured (usually zero) fee for good.
 *
 * Rules this keeps:
 * - One job, one provider transaction: the fee is fetched by the provider's own
 *   reference (Kashier's TX-...), never by our order id.
 * - It never rewrites a posted figure: a job whose fee is already known is
 *   skipped, and the ledger function it calls refuses a row that already has a
 *   non-zero gateway fee.
 * - It is idempotent: re-running it over the same jobs posts nothing new.
 * - A failure moves the job's reason and pushes its next attempt out; it never
 *   deletes the job or the evidence.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { logPaymentEvent } from '@/lib/payment/logger';
import { fetchActualGatewayFee, type ActualFee, type GatewayCredentialsLike } from './gateway-fee-actuals';
import { getGatewayById } from '@/lib/payment/repository';

/**
 * Attempts per job. The drain runs once a day (Vercel Hobby allows one cron run
 * a day), so this is a month of daily retries rather than five attempts in a day:
 * a key that lost a permission gets fixed, and the queue picks the job back up
 * instead of giving up on it after five days.
 */
export const MAX_FEE_JOB_ATTEMPTS = 30;
const RETRY_DELAY_MS = 6 * 60 * 60_000;

export interface DrainJobRow {
  id: string;
  gateway_id: string | null;
  provider_txn_id: string;
  currency: string;
  gross_minor: number;
  fee_minor: number | null;
  state: string;
  attempts: number;
}

export type DrainDecision =
  | { action: 'fetch' }
  | { action: 'skip'; why: 'not_waiting' | 'already_priced' | 'too_many_attempts' | 'no_reference' };

/** Whether this job should be priced now. Pure, so the rule can be tested. */
export function decideDrain(job: Pick<DrainJobRow, 'state' | 'fee_minor' | 'provider_txn_id' | 'attempts'>): DrainDecision {
  if (job.state !== 'awaiting_evidence') return { action: 'skip', why: 'not_waiting' };
  if (job.fee_minor !== null) return { action: 'skip', why: 'already_priced' };
  if (!job.provider_txn_id || !job.provider_txn_id.trim()) return { action: 'skip', why: 'no_reference' };
  if (job.attempts >= MAX_FEE_JOB_ATTEMPTS) return { action: 'skip', why: 'too_many_attempts' };
  return { action: 'fetch' };
}

export interface DrainSummary {
  considered: number;
  posted: number;
  failed: number;
  skipped: number;
  details: Array<{ job: string; txn: string; result: string }>;
}

/**
 * Price every waiting job it can, and say what happened to the rest.
 *
 * The ledger write goes through apply_actual_gateway_fee (migration v301), which
 * recomputes the teacher/platform split with the same formula the activation
 * uses and refuses a row that already carries a fee.
 */
export async function drainGatewayFeeJobs(limit = 20): Promise<DrainSummary> {
  const summary: DrainSummary = { considered: 0, posted: 0, failed: 0, skipped: 0, details: [] };

  const { data: jobs, error } = await supabaseServer
    .from('gateway_fee_posting_jobs')
    .select('id, gateway_id, provider_txn_id, currency, gross_minor, fee_minor, state, attempts')
    .eq('state', 'awaiting_evidence')
    .order('next_attempt_at', { ascending: true, nullsFirst: true })
    .limit(limit);

  if (error) {
    logPaymentEvent({ level: 'error', operation: 'cron_reconcile', provider: 'gateway', success: false, errorCode: 'FEE_DRAIN_READ_FAILED', message: error.message });
    return summary;
  }

  for (const raw of (jobs ?? []) as DrainJobRow[]) {
    summary.considered++;
    const decision = decideDrain(raw);
    if (decision.action === 'skip') {
      summary.skipped++;
      summary.details.push({ job: raw.id, txn: raw.provider_txn_id, result: `skip:${decision.why}` });
      continue;
    }

    let fee: ActualFee | null = null;
    let failure = 'provider_unavailable';
    try {
      const gateway = raw.gateway_id ? await getGatewayById(raw.gateway_id) : null;
      if (!gateway) throw new Error('gateway not found');
      const sandbox = gateway.environment === 'sandbox'
        || (gateway.configuration as { mode?: string } | undefined)?.mode === 'test';
      const creds: GatewayCredentialsLike = {
        ...(gateway.credentials ?? {}),
        ...(gateway.provider === 'kashier' && sandbox ? { apiBase: 'https://test-api.kashier.io' } : {}),
      };
      fee = await fetchActualGatewayFee(gateway.provider ?? '', raw.provider_txn_id, creds);
    } catch (err) {
      const detail = err as { detail?: { kind?: string; status?: number }; message?: string };
      failure = detail?.detail?.kind === 'fee_components_missing' ? 'fee_components_missing' : 'provider_unavailable';
      logPaymentEvent({
        level: 'warn',
        operation: 'cron_reconcile',
        provider: 'kashier',
        success: false,
        errorCode: `FEE_DRAIN_${failure.toUpperCase()}`,
        message: `${raw.provider_txn_id}: ${detail?.message ?? 'lookup failed'}${detail?.detail?.status ? ` (status ${detail.detail.status})` : ''}`.slice(0, 500),
      });
    }

    const feeMinor = fee && fee.fee !== null && fee.vat !== null
      ? Math.round((fee.fee + fee.vat) * 100)
      : null;

    if (feeMinor === null || feeMinor < 0 || feeMinor > raw.gross_minor) {
      summary.failed++;
      await supabaseServer
        .from('gateway_fee_posting_jobs')
        .update({
          reason: failure,
          attempts: raw.attempts + 1,
          next_attempt_at: new Date(Date.now() + RETRY_DELAY_MS).toISOString(),
        })
        .eq('id', raw.id)
        .eq('state', 'awaiting_evidence');
      summary.details.push({ job: raw.id, txn: raw.provider_txn_id, result: `failed:${failure}` });
      continue;
    }

    const { data: orderLinks } = await supabaseServer
      .from('gateway_fee_posting_job_orders')
      .select('order_id, paid_minor')
      .eq('job_id', raw.id);

    const links = (orderLinks ?? []) as Array<{ order_id: string; paid_minor: number }>;
    let applied = 0;
    for (const link of links) {
      const share = links.length === 1
        ? feeMinor
        : Math.round((feeMinor * link.paid_minor) / links.reduce((s, l) => s + l.paid_minor, 0));
      const { error: rpcErr } = await supabaseServer.rpc('apply_actual_gateway_fee', {
        p_order_id: link.order_id,
        p_fee: share / 100,
        p_source: fee?.source ?? 'kashier_trx',
        p_transaction_ref: raw.provider_txn_id,
      });
      if (!rpcErr) applied++;
    }

    if (applied === 0) {
      summary.failed++;
      await supabaseServer
        .from('gateway_fee_posting_jobs')
        .update({
          reason: 'allocation_mismatch',
          attempts: raw.attempts + 1,
          next_attempt_at: new Date(Date.now() + RETRY_DELAY_MS).toISOString(),
        })
        .eq('id', raw.id)
        .eq('state', 'awaiting_evidence');
      summary.details.push({ job: raw.id, txn: raw.provider_txn_id, result: 'failed:apply' });
      continue;
    }

    await supabaseServer
      .from('gateway_fee_posting_jobs')
      .update({
        state: 'posted',
        reason: 'verified_fee',
        fee_minor: feeMinor,
        fee_source: 'inquiry',
        posted_at: new Date().toISOString(),
        attempts: raw.attempts + 1,
      })
      .eq('id', raw.id)
      .eq('state', 'awaiting_evidence');

    summary.posted++;
    summary.details.push({ job: raw.id, txn: raw.provider_txn_id, result: `posted:${feeMinor}` });
  }

  return summary;
}
