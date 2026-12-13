/**
 * What gateway fee an activation should post to the ledger.
 *
 * v209 already splits a deducted gateway fee between the teacher and the
 * platform inside activate_subscription_after_payment, but the amount it splits
 * comes from order_fees — our own configured figure, not the provider's.
 *
 * Kashier reports the fee it actually charged on the transaction detail:
 * `body.order.feeTrxAmount` plus `body.order.feeVatAmount`, in EGP with two
 * decimals. When those fields are present, bound to the same verified
 * transaction, in the right currency, and not larger than the charge, this
 * module returns that figure for the activation to post. Otherwise it returns
 * "post the configured figure", which is exactly today's behaviour, and the
 * reconciliation job keeps the evidence.
 *
 * It never invents a number: a missing field, a malformed one, another
 * currency, a fee larger than the charge, or a settlement that contradicts the
 * components all fall back to the configured figure with a reason.
 *
 * Paymob is wired the same way through `paymobActivationFee`: its transaction
 * object documents `merchant_commission`, and a zero (which is what a Paymob
 * sandbox transaction reports in every fee column) is never posted.
 */

export type FeeSource = 'kashier_trx' | 'paymob_inquiry';

export type ActivationFeeDecision =
  | { kind: 'post_actual'; totalMinor: number; source: FeeSource }
  | {
      kind: 'post_configured';
      reason:
        | 'provider_not_wired'
        | 'fee_components_missing'
        | 'fee_malformed'
        | 'currency_mismatch'
        | 'fee_exceeds_charge'
        | 'settlement_contradicts'
        | 'zero_unconfirmed'
        | 'no_transaction';
    };

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

/** Kashier sends these as decimal strings ("5.00"); accept a plain number too. */
function majorToMinor(value: unknown): number | undefined {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return undefined;
    const minor = Math.round(value * 100);
    return Number.isSafeInteger(minor) ? minor : undefined;
  }
  if (typeof value !== 'string') return undefined;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return undefined;
  const minor = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(minor) ? minor : undefined;
}

export interface KashierFeeEvidence {
  raw: unknown;
  grossMinor: number;
  currency: string;
  /** Only when the provider also reports what it will settle, in minor units. */
  settlementMinor?: number;
}

/**
 * Kashier's own fee for one verified transaction, or a reason to keep the
 * configured figure. Callers must bind `raw` to the transaction they verified.
 */
export function kashierActivationFee(input: KashierFeeEvidence): ActivationFeeDecision {
  if (!Number.isSafeInteger(input.grossMinor) || input.grossMinor <= 0) {
    return { kind: 'post_configured', reason: 'no_transaction' };
  }
  const root = object(input.raw);
  if (!root) return { kind: 'post_configured', reason: 'fee_components_missing' };

  const envelope = object(root.body) ?? object(root.data) ?? root;
  const order = object(envelope.order);
  if (!order) return { kind: 'post_configured', reason: 'fee_components_missing' };

  const fee = majorToMinor(order.feeTrxAmount);
  const vat = majorToMinor(order.feeVatAmount);
  // Both components are required. A missing VAT is not zero VAT.
  if (fee === undefined || vat === undefined) return { kind: 'post_configured', reason: 'fee_components_missing' };

  const reportedCurrency = order.currency ?? envelope.currency ?? root.currency;
  if (typeof reportedCurrency === 'string' && reportedCurrency.toUpperCase() !== input.currency.toUpperCase()) {
    return { kind: 'post_configured', reason: 'currency_mismatch' };
  }

  const total = fee + vat;
  if (!Number.isSafeInteger(total) || total < 0) return { kind: 'post_configured', reason: 'fee_malformed' };
  if (total > input.grossMinor) return { kind: 'post_configured', reason: 'fee_exceeds_charge' };
  // Kashier's list endpoint reports a zero fee for transactions that were
  // charged one, so a zero only counts when the settlement confirms it.
  if (total === 0 && input.settlementMinor === undefined) {
    return { kind: 'post_configured', reason: 'zero_unconfirmed' };
  }

  // When the provider also says what it settles, the components have to explain
  // the difference. Otherwise the numbers are in conflict and neither is posted.
  if (input.settlementMinor !== undefined) {
    if (!Number.isSafeInteger(input.settlementMinor) || input.settlementMinor <= 0) {
      return { kind: 'post_configured', reason: 'fee_malformed' };
    }
    if (input.grossMinor - total !== input.settlementMinor) {
      return { kind: 'post_configured', reason: 'settlement_contradicts' };
    }
  }

  return { kind: 'post_actual', totalMinor: total, source: 'kashier_trx' };
}

export interface PaymobFeeEvidence {
  /** `merchant_commission` from the transaction object, in EGP (null when Paymob sent none). */
  fee: number | null;
  /** Paymob's own `vat` field, when the transaction object carries one. */
  vat: number | null;
  /** The currency Paymob reported for the transaction, if any. */
  reportedCurrency: string | null;
  grossMinor: number;
  currency: string;
}

/**
 * Paymob's own fee for one verified transaction, or a reason to keep the
 * configured figure.
 *
 * Paymob's transaction object documents one commission field,
 * `merchant_commission` (an integer, in cents); `fetchPaymobFee` also accepts
 * `accept_fees` / `purchase_fees` / `commission_fees` for integrations that
 * expose the older names. No VAT field is documented for the transaction, so a
 * missing VAT is treated as "not reported", not as zero VAT: the fee is posted
 * as Paymob reported it, with no VAT split, which is exactly how v304 stores an
 * evidence row when it has no VAT.
 *
 * A zero is never posted. Our own reading of a Paymob sandbox transaction was
 * zeros in every fee column, so a zero says "Paymob has not priced this yet",
 * not "this payment was free"; the job stays in the queue and the daily drain
 * asks again.
 */
export function paymobActivationFee(input: PaymobFeeEvidence): ActivationFeeDecision {
  if (!Number.isSafeInteger(input.grossMinor) || input.grossMinor <= 0) {
    return { kind: 'post_configured', reason: 'no_transaction' };
  }
  if (input.fee === null) return { kind: 'post_configured', reason: 'fee_components_missing' };
  if (!Number.isFinite(input.fee) || input.fee < 0) return { kind: 'post_configured', reason: 'fee_malformed' };
  if (input.reportedCurrency && input.reportedCurrency.toUpperCase() !== input.currency.toUpperCase()) {
    return { kind: 'post_configured', reason: 'currency_mismatch' };
  }
  const feeMinor = Math.round(input.fee * 100);
  const vatMinor = input.vat === null ? 0 : Math.round(input.vat * 100);
  if (!Number.isSafeInteger(feeMinor) || !Number.isSafeInteger(vatMinor) || vatMinor < 0) {
    return { kind: 'post_configured', reason: 'fee_malformed' };
  }
  const total = feeMinor + vatMinor;
  if (total > input.grossMinor) return { kind: 'post_configured', reason: 'fee_exceeds_charge' };
  if (total === 0) return { kind: 'post_configured', reason: 'zero_unconfirmed' };
  return { kind: 'post_actual', totalMinor: total, source: 'paymob_inquiry' };
}

export interface DeductedFeeSplit {
  teacherMinor: number;
  platformMinor: number;
}

/**
 * The v209 split, in integer minor units: the teacher bears `sharePercent` of
 * the fee (rounded to the piastre), the platform the rest. Mirrors
 * ROUND(fee * share / 100, 2) and fee - that in the database function.
 */
export function splitDeductedFee(totalMinor: number, sharePercent: number): DeductedFeeSplit | null {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) return null;
  if (!Number.isFinite(sharePercent) || sharePercent < 0 || sharePercent > 100) return null;
  const teacherMinor = Math.round((totalMinor * sharePercent) / 100);
  return { teacherMinor, platformMinor: totalMinor - teacherMinor };
}

/** What the activation RPC should be told, if anything. */
export function ledgerFeeArgument(decision: ActivationFeeDecision): { actualMinor: number | null; source: FeeSource | null } {
  return decision.kind === 'post_actual'
    ? { actualMinor: decision.totalMinor, source: decision.source }
    : { actualMinor: null, source: null };
}
