import { supabaseServer } from '@/lib/supabase-server';
import { logPaymentEvent } from '@/lib/payment/logger';
import type { FeeLookupFailure } from './activation-fee';

/**
 * Record WHY a gateway fee could not be established.
 *
 * The queue job used to keep the default reason `not_checked` whether the
 * provider answered 404, refused the key, or simply had no fee fields. That
 * made every failure look the same. The job now carries the bucket, and the
 * audit log carries the status and a truncated body.
 *
 * Nothing here can fail an activation: it runs after the grant and swallows its
 * own errors.
 *
 * v302: the activation now carries the reason itself (p_fee_reason) and the queue
 * row is created with it, because this UPDATE ran before the row existed and
 * matched nothing. The UPDATE is kept for the case it does cover: a job that is
 * already there from an earlier attempt, still unlabelled.
 */
export type JobReason = 'provider_unavailable' | 'fee_components_missing' | 'provider_not_wired';

export function jobReasonFor(failure: FeeLookupFailure): JobReason {
  if (failure.kind === 'fee_components_missing') return 'fee_components_missing';
  if (failure.kind === 'provider_not_wired') return 'provider_not_wired';
  return 'provider_unavailable';
}

export async function recordFeeLookupFailure(
  gatewayId: string | null | undefined,
  failure: FeeLookupFailure,
): Promise<void> {
  const reason = jobReasonFor(failure);
  try {
    logPaymentEvent({
      level: 'warn',
      operation: 'verifyPayment',
      provider: failure.provider,
      success: false,
      errorCode: `FEE_LOOKUP_${reason.toUpperCase()}`,
      message: `${failure.transactionId ?? 'no transaction id'}: ${failure.detail}`.slice(0, 500),
    });
  } catch {
    // logging must never break a payment path
  }

  if (!gatewayId || !failure.transactionId) return;
  try {
    await supabaseServer
      .from('gateway_fee_posting_jobs')
      .update({ reason })
      .eq('gateway_id', gatewayId)
      .eq('provider_txn_id', failure.transactionId)
      // Only a job nobody has looked at yet is relabelled; a verified job keeps its verdict.
      .eq('reason', 'not_checked');
  } catch {
    // bookkeeping only
  }
}
