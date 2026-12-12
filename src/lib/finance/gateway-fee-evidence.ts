/** Verified provider facts, normalized by the adapter to integer minor units. */
export interface VerifiedFee {
  amountMinor: number;
  currency: string;
}

export type InquiryFeeResult =
  | { kind: 'reported'; fee: VerifiedFee }
  | { kind: 'confirmed_absent' }
  | { kind: 'unavailable' };

export type FeePostingDecision =
  | { kind: 'actual'; source: 'callback' | 'inquiry'; fee: VerifiedFee }
  | { kind: 'configured_fallback' }
  | { kind: 'awaiting_provider' }
  | { kind: 'historical_untouched' };

function validFee(value: VerifiedFee, currency: string): boolean {
  return value.currency === currency && Number.isSafeInteger(value.amountMinor) && value.amountMinor >= 0;
}

/** This function makes no writes and never substitutes an estimate for unavailable evidence. */
export async function decideGatewayFeePosting(input: {
  currency: string;
  hasPostedLedger: boolean;
  hasSettledPayoutOrCompletedTransfer: boolean;
  authenticatedCallbackFee?: VerifiedFee;
  inquire: () => Promise<InquiryFeeResult>;
}): Promise<FeePostingDecision> {
  if (input.hasPostedLedger || input.hasSettledPayoutOrCompletedTransfer) {
    return { kind: 'historical_untouched' };
  }
  if (input.authenticatedCallbackFee && validFee(input.authenticatedCallbackFee, input.currency)) {
    return { kind: 'actual', source: 'callback', fee: input.authenticatedCallbackFee };
  }
  let result: InquiryFeeResult;
  try {
    result = await input.inquire();
  } catch {
    return { kind: 'awaiting_provider' };
  }
  if (result.kind === 'reported' && validFee(result.fee, input.currency)) {
    return { kind: 'actual', source: 'inquiry', fee: result.fee };
  }
  return result.kind === 'confirmed_absent' && !input.authenticatedCallbackFee
    ? { kind: 'configured_fallback' }
    : { kind: 'awaiting_provider' };
}

/** Allocate one transaction fee proportionally, with deterministic minor-unit rounding. */
export function allocateActualGatewayFee(
  totalMinor: number,
  orders: readonly { id: string; paidMinor: number }[],
): Map<string, number> | null {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0 || orders.length === 0 ||
      orders.some((order) => !order.id || !Number.isSafeInteger(order.paidMinor) || order.paidMinor <= 0) ||
      new Set(orders.map((order) => order.id)).size !== orders.length) return null;
  const totalPaid = orders.reduce((total, order) => total + BigInt(order.paidMinor), BigInt(0));
  const parts = orders.map(({ id, paidMinor }) => {
    const numerator = BigInt(totalMinor) * BigInt(paidMinor);
    return { id, amount: Number(numerator / totalPaid), remainder: numerator % totalPaid };
  }).sort((a, b) => a.remainder === b.remainder ? (a.id < b.id ? -1 : a.id === b.id ? 0 : 1) : (a.remainder > b.remainder ? -1 : 1));
  const remaining = totalMinor - parts.reduce((sum, part) => sum + part.amount, 0);
  return new Map(parts.map((part, index) => [part.id, part.amount + (index < remaining ? 1 : 0)]));
}

export type SettlementFeeCheck =
  | { kind: 'no_settlement_evidence' }
  | { kind: 'corroborated'; fee: VerifiedFee }
  | { kind: 'unattributed_deduction'; deducted: VerifiedFee };

/** A payout difference shows the total withheld, not the reason it was withheld. */
export function checkSettlementFee(
  gross: VerifiedFee,
  settled: VerifiedFee | undefined,
  confirmedFeeAndVat?: VerifiedFee,
): SettlementFeeCheck {
  if (!settled || !validFee(gross, gross.currency) || !validFee(settled, gross.currency)
      || settled.amountMinor <= 0 || settled.amountMinor >= gross.amountMinor) {
    return { kind: 'no_settlement_evidence' };
  }
  const deducted = { currency: gross.currency, amountMinor: gross.amountMinor - settled.amountMinor };
  if (confirmedFeeAndVat && validFee(confirmedFeeAndVat, gross.currency)
      && confirmedFeeAndVat.amountMinor === deducted.amountMinor) {
    return { kind: 'corroborated', fee: deducted };
  }
  return { kind: 'unattributed_deduction', deducted };
}

export interface FeeJobOrder {
  id: string;
  paidMinor: number;
  hasLedger: boolean;
  hasSettledPayoutOrCompletedTransfer: boolean;
}

/** Pure planning step. The posting procedure must re-read these guards under lock. */
export function planFeeJobPosting(input: {
  decision: FeePostingDecision;
  gross: VerifiedFee;
  orders: readonly FeeJobOrder[];
  configuredFeeMinorByOrder?: ReadonlyMap<string, number>;
}):
  | { kind: 'historical_untouched' }
  | { kind: 'awaiting_provider' }
  | { kind: 'allocation_mismatch' }
  | { kind: 'ready'; allocations: Map<string, number>; source: 'callback' | 'inquiry' | 'configured_fallback' } {
  const { decision, orders, gross } = input;
  if (decision.kind === 'historical_untouched' || orders.some((order) => order.hasLedger || order.hasSettledPayoutOrCompletedTransfer)) {
    return { kind: 'historical_untouched' };
  }
  if (decision.kind === 'awaiting_provider') return { kind: 'awaiting_provider' };
  if (!validFee(gross, gross.currency) || gross.amountMinor <= 0 || orders.length === 0 ||
      orders.some((order) => !order.id || !Number.isSafeInteger(order.paidMinor) || order.paidMinor <= 0) ||
      new Set(orders.map((order) => order.id)).size !== orders.length ||
      orders.reduce((sum, order) => sum + BigInt(order.paidMinor), BigInt(0)) !== BigInt(gross.amountMinor)) {
    return { kind: 'allocation_mismatch' };
  }
  if (decision.kind === 'actual') {
    if (!validFee(decision.fee, gross.currency) || decision.fee.amountMinor > gross.amountMinor) return { kind: 'allocation_mismatch' };
    const allocations = allocateActualGatewayFee(decision.fee.amountMinor, orders);
    return allocations ? { kind: 'ready', allocations, source: decision.source } : { kind: 'allocation_mismatch' };
  }
  const fallback = input.configuredFeeMinorByOrder;
  if (!fallback || fallback.size !== orders.length) return { kind: 'allocation_mismatch' };
  const allocations = new Map<string, number>();
  for (const order of orders) {
    const fee = fallback.get(order.id);
    if (fee === undefined || !Number.isSafeInteger(fee) || fee < 0 || fee > order.paidMinor) return { kind: 'allocation_mismatch' };
    allocations.set(order.id, fee);
  }
  return { kind: 'ready', source: 'configured_fallback', allocations };
}
