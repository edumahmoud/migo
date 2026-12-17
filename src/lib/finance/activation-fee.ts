/**
 * The two extra arguments every paid path passes to
 * activate_subscription_after_payment.
 *
 * The activation posts a gateway fee. Without these arguments it posts the
 * configured figure from order_fees, which is what every path did until now.
 * With them it posts what Kashier actually charged, split between the teacher
 * and the platform by the same database formula.
 *
 * Rules this keeps:
 * - It never throws. A provider that is down, slow, or answers nonsense must not
 *   stop a student from being enrolled; the activation simply runs with the
 *   configured fee.
 * - It never guesses. Only a fee the provider reported for this exact
 *   transaction, in this currency, no larger than the charge, becomes the
 *   posted figure. Anything else returns nulls.
 * - A multi-order transaction is split across its orders by paid amount, with
 *   exact minor units and a deterministic remainder, so the same transaction
 *   fee is never posted twice.
 * - Paymob is not wired: its sandbox reports zeros and no field precedence is
 *   known, so it always returns nulls and stays on the configured figure.
 * - When the lookup fails it says why, as p_fee_reason, so the activation can
 *   create its queue job already labelled. The reason used to be written by a
 *   separate UPDATE that ran before the job existed, and was lost (v302).
 */
import { allocateActualGatewayFee } from './gateway-fee-evidence';
import { kashierActivationFee, paymobActivationFee } from './gateway-fee-posting';
import { fetchActualGatewayFee, type ActualFee, type GatewayCredentialsLike } from './gateway-fee-actuals';
import { getGatewayById } from '@/lib/payment/repository';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';
import { jobReasonFor, recordFeeLookupFailure, type JobReason } from './gateway-fee-job-reason';
import { supabaseServer } from '@/lib/supabase-server';

export interface ActivationFeeParams {
  p_actual_gateway_fee: number | null;
  p_actual_fee_source: string | null;
  /**
   * Why the fee could not be established. Present only when the lookup failed;
   * the activation function writes it on the queue job it creates (v302).
   */
  p_fee_reason?: JobReason;
}

const NONE: ActivationFeeParams = { p_actual_gateway_fee: null, p_actual_fee_source: null };

export interface ActivationFeeInput {
  /** The gateway that took the payment, as stored on the order. */
  gatewayId?: string | null;
  /** The gateway's own provider name, when the caller already has it. */
  provider?: string | null | undefined;
  /** The provider's transaction id, or the stored payment reference it is derived from. */
  transactionId?: string | null | undefined;
  currency: string;
  /** The order this call is activating. */
  orderId: string;
  /** Every order the transaction paid, with what each was charged, in minor units. */
  siblings: readonly { id: string; paidMinor: number }[];
  credentials?: GatewayCredentialsLike;
  /**
   * The fee the provider already reported in the callback that triggered this
   * activation. When present for Paymob, the inquiry call is skipped entirely.
   */
  providerFee?: ActualFee | null;
  /** Injectable for tests. */
  fetchFee?: (provider: string, txnId: string, creds: GatewayCredentialsLike) => Promise<ActualFee>;
  /**
   * Called when the fee could not be established, with the reason the provider
   * gave. The activation still proceeds on the configured figure - a paid
   * student must not wait on a fee lookup - but the failure is no longer
   * silent: the queue job records why.
   */
  onFailure?: (failure: FeeLookupFailure) => void | Promise<void>;
}

export interface FeeLookupFailure {
  provider: string;
  transactionId: string | null;
  kind: 'provider_unavailable' | 'fee_components_missing' | 'provider_not_wired' | 'no_transaction';
  detail: string;
}

/** Minor units of a major-unit amount, or null when it is not a clean piastre value. */
function toMinor(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) && Math.abs(minor - amount * 100) < 0.005 ? minor : null;
}

export async function activationFeeParams(input: ActivationFeeInput): Promise<ActivationFeeParams> {
  // Every caller records why a fee was not established; the queue job used to
  // keep "not_checked" whether the provider 404'd or simply had no fee fields.
  const report = input.onFailure ?? ((failure: FeeLookupFailure) =>
    recordFeeLookupFailure(input.gatewayId ?? null, failure));

  // Awaited so the record exists before the activation call, and swallowed so a
  // bookkeeping failure can never stop a paid student from being enrolled.
  const reportSafely = async (failure: FeeLookupFailure): Promise<void> => {
    try {
      await report(failure);
    } catch {
      // bookkeeping only
    }
  };

  // Keep the gateway's own reference on the order. Kashier charges fees against
  // TX-..., not our uuid, and until now the reference only survived inside the
  // queue job.
  const keepReference = (ref: string | null | undefined) => {
    const value = (ref ?? '').trim();
    if (!value || !input.orderId) return;
    void supabaseServer
      .from('orders')
      .update({ gateway_transaction_ref: value })
      .eq('id', input.orderId)
      .then(() => undefined, () => undefined);
  };

  let provider = (input.provider ?? '').toLowerCase();
  let credentials: GatewayCredentialsLike = input.credentials ?? {};
  let transactionId = input.transactionId ?? null;

  if (input.gatewayId) {
    try {
      const gateway = await getGatewayById(input.gatewayId);
      if (!gateway) return NONE;
      provider = (gateway.provider ?? '').toLowerCase();
      transactionId = gatewayTransactionRefFromReference(gateway.provider, input.transactionId ?? null);
      keepReference(transactionId);
      // A sandbox gateway must be asked on the sandbox host; the live host
      // answers 401 to a test key.
      const sandbox = gateway.environment === 'sandbox'
        || (gateway.configuration as { mode?: string } | undefined)?.mode === 'test';
      credentials = {
        ...(gateway.credentials ?? {}),
        ...(gateway.provider === 'kashier' && sandbox ? { apiBase: 'https://test-api.kashier.io' } : {}),
      };
    } catch {
      return NONE;
    }
  }

  // Kashier and Paymob both publish a per-transaction fee; anything else is not wired.
  if (provider !== 'kashier' && provider !== 'paymob') return NONE;
  if (!transactionId) return NONE;

  const grossMinor = input.siblings.reduce((sum, order) => sum + order.paidMinor, 0);
  const own = input.siblings.find((order) => order.id === input.orderId);
  if (!own || grossMinor <= 0 || !Number.isSafeInteger(grossMinor)) return NONE;

  let actual: ActualFee;
  try {
    // A Paymob callback carries the transaction object, so its fee is already in
    // hand. Asking the inquiry endpoint again would be a second network call for
    // a number we were just given.
    const fromCallback = provider === 'paymob' ? input.providerFee ?? null : null;
    actual = fromCallback ?? await (input.fetchFee ?? fetchActualGatewayFee)(provider, transactionId, credentials);
  } catch (err) {
    const unavailable = err as { detail?: { status?: number; body?: string; kind?: FeeLookupFailure['kind'] }; reason?: string; message?: string };
    const failure: FeeLookupFailure = {
      provider,
      transactionId,
      kind: unavailable?.detail?.kind ?? 'provider_unavailable',
      detail: [unavailable?.message ?? 'lookup failed', unavailable?.detail?.status ? `status ${unavailable.detail.status}` : '', unavailable?.detail?.body ?? '']
        .filter(Boolean).join(' | ').slice(0, 400),
    };
    await reportSafely(failure);
    return { ...NONE, p_fee_reason: jobReasonFor(failure) };
  }

  // The provider's own order id, kept next to the payment for anyone reading the
  // ledger or calling support. Never overwrites a value that is already there.
  if (actual.gatewayOrderId && input.orderId) {
    void supabaseServer
      .from('financial_ledger')
      .update({ gateway_order_id: actual.gatewayOrderId })
      .eq('order_id', input.orderId)
      .is('gateway_order_id', null)
      .then(() => undefined, () => undefined);
  }

  const decision = provider === 'paymob'
    ? paymobActivationFee({
        fee: actual.fee,
        vat: actual.vat,
        reportedCurrency: actual.currency,
        grossMinor,
        currency: input.currency,
        source: actual.source === 'paymob_trx' ? 'paymob_trx' : 'paymob_inquiry',
      })
    : kashierActivationFee({ raw: actual.raw, grossMinor, currency: input.currency });
  if (decision.kind !== 'post_actual') {
    const failure: FeeLookupFailure = {
      provider,
      transactionId,
      kind: 'fee_components_missing',
      detail: `decision ${decision.kind}${'reason' in decision ? `: ${decision.reason}` : ''}`.slice(0, 400),
    };
    await reportSafely(failure);
    return { ...NONE, p_fee_reason: jobReasonFor(failure) };
  }

  if (input.siblings.length === 1) {
    return { p_actual_gateway_fee: decision.totalMinor / 100, p_actual_fee_source: decision.source };
  }

  const allocation = allocateActualGatewayFee(decision.totalMinor, input.siblings);
  const share = allocation?.get(input.orderId);
  if (share === undefined) return NONE;
  return { p_actual_gateway_fee: share / 100, p_actual_fee_source: decision.source };
}

/** Minor units for a list of orders, dropping any amount that is not a clean piastre value. */
export function orderMinorUnits(orders: readonly { id: string; amount: number }[]): { id: string; paidMinor: number }[] | null {
  const result: { id: string; paidMinor: number }[] = [];
  for (const order of orders) {
    const minor = toMinor(order.amount);
    if (minor === null) return null;
    result.push({ id: order.id, paidMinor: minor });
  }
  return result.length ? result : null;
}
