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
 */
import { allocateActualGatewayFee } from './gateway-fee-evidence';
import { kashierActivationFee } from './gateway-fee-posting';
import { fetchActualGatewayFee, type ActualFee, type GatewayCredentialsLike } from './gateway-fee-actuals';
import { getGatewayById } from '@/lib/payment/repository';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';

export interface ActivationFeeParams {
  p_actual_gateway_fee: number | null;
  p_actual_fee_source: string | null;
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
  /** Injectable for tests. */
  fetchFee?: (provider: string, txnId: string, creds: GatewayCredentialsLike) => Promise<ActualFee>;
}

/** Minor units of a major-unit amount, or null when it is not a clean piastre value. */
function toMinor(amount: number): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const minor = Math.round(amount * 100);
  return Number.isSafeInteger(minor) && Math.abs(minor - amount * 100) < 0.005 ? minor : null;
}

export async function activationFeeParams(input: ActivationFeeInput): Promise<ActivationFeeParams> {
  let provider = (input.provider ?? '').toLowerCase();
  let credentials: GatewayCredentialsLike = input.credentials ?? {};
  let transactionId = input.transactionId ?? null;

  if (input.gatewayId) {
    try {
      const gateway = await getGatewayById(input.gatewayId);
      if (!gateway) return NONE;
      provider = (gateway.provider ?? '').toLowerCase();
      transactionId = gatewayTransactionRefFromReference(gateway.provider, input.transactionId ?? null);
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

  if (provider !== 'kashier') return NONE; // Paymob and anything else: not wired.
  if (!transactionId) return NONE;

  const grossMinor = input.siblings.reduce((sum, order) => sum + order.paidMinor, 0);
  const own = input.siblings.find((order) => order.id === input.orderId);
  if (!own || grossMinor <= 0 || !Number.isSafeInteger(grossMinor)) return NONE;

  let actual: ActualFee;
  try {
    actual = await (input.fetchFee ?? fetchActualGatewayFee)(provider, transactionId, credentials);
  } catch {
    return NONE;
  }

  const decision = kashierActivationFee({ raw: actual.raw, grossMinor, currency: input.currency });
  if (decision.kind !== 'post_actual') return NONE;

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
