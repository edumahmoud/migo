import { INTERNAL_REFERENCE_PREFIXES } from './display-reference';
/**
 * What a provider reference is, per gateway (v257).
 *
 * Until now every periodic check treated `orders.provider_order_ref` as a
 * Paymob reference. That was true while Paymob was the only gateway taking
 * money, and it silently turned into a false alarm the moment Kashier started
 * taking payments: a Kashier transaction id (`TX-5565791818`) is neither
 * numeric nor one of our placeholders, and a check that assumes Paymob reports
 * it as an anomaly.
 *
 * This module is the single place that answers "does this reference belong to
 * this gateway?", so a new gateway adds a rule here instead of teaching every
 * check a new pattern.
 */

/** References we generate ourselves — never a gateway's. */
const INTERNAL_PREFIXES = INTERNAL_REFERENCE_PREFIXES;

/** Paymob hands back a numeric transaction/order id. */
const PAYMOB_REF = /^[0-9]{4,}$/;

/** Kashier's transaction id is `TX-…`; a payment session id is a uuid. */
const KASHIER_REF = /^(TX-[A-Za-z0-9]+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export function isInternalReference(ref: string | null | undefined): boolean {
  const value = (ref ?? '').trim();
  if (!value) return false;
  const lower = value.toLowerCase();
  return INTERNAL_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

/** True when `ref` is a reference the given gateway could have produced. */
export function isGatewayReferenceFor(provider: string | null | undefined, ref: string | null | undefined): boolean {
  const value = (ref ?? '').trim();
  if (!value || isInternalReference(value)) return false;
  switch ((provider ?? '').trim().toLowerCase()) {
    case 'paymob':
      return PAYMOB_REF.test(value);
    case 'kashier':
      return KASHIER_REF.test(value);
    default:
      // Unknown gateway: accept anything we did not generate ourselves rather
      // than claim it is wrong.
      return true;
  }
}

/**
 * A gateway fee of zero is a finding only when the gateway should have charged
 * one. Kashier reports the fee on its own settlement, so a zero fee on a
 * Kashier order is legitimate until its statement says otherwise; a Paymob
 * order with no fee is worth looking at.
 */
export function zeroGatewayFeeIsAnomaly(
  provider: string | null | undefined,
  hasFeeRule: boolean = true,
): boolean {
  // A zero fee is only suspicious when a fee rule exists for this gateway: with
  // no rule there is nothing to charge, so zero is the honest number. Every
  // gateway is judged the same way — Kashier used to be exempt, which hid its
  // missing fee rule behind a "legitimate zero".
  const name = (provider ?? '').trim().toLowerCase();
  if (!name) return false;
  return hasFeeRule;
}
