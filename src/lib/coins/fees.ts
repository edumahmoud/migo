import { supabaseServer } from '@/lib/supabase-server';
import { fetchActualGatewayFee } from '@/lib/finance/gateway-fee-actuals';
import { loadCoinGatewayCredentials } from './provider';

/**
 * The fee a gateway actually charged on a coin top-up, stored on the order.
 *
 * The coins rail used to record nothing about fees, so a top-up read as fee-free revenue and any
 * profit built on it was too high. This module asks the provider itself — the same call the course
 * ledger uses (`lib/finance/gateway-fee-actuals.ts`) — and writes the number it reports:
 *
 *   Kashier  `body.order.feeTrxAmount` + `body.order.feeVatAmount` (per transaction)
 *   Paymob   `merchant_commission` + `vat`
 *
 * Two rules it never breaks:
 *   - it never invents a figure: no transaction id, no gateway answer, a malformed answer, or a fee
 *     larger than the charge all leave the columns NULL and say why, so the reconcile job retries;
 *   - it never overwrites a stored fee: the update is conditional on `gateway_fee_source` being
 *     NULL, so a second call is a no-op rather than a slow drift.
 */

export type CoinFeeFailure =
  | 'not_a_provider_order'
  | 'no_transaction'
  | 'no_gateway'
  | 'provider_error'
  | 'fee_malformed'
  | 'fee_exceeds_charge'
  | 'write_failed';

export interface CoinFeeOutcome {
  recorded: boolean;
  reason?: CoinFeeFailure;
  /** What the provider actually answered, so a missing fee can be diagnosed without a guess. */
  detail?: string;
  /** The provider's own figure, in EGP, when it answered. */
  fee?: number;
  vat?: number;
  total?: number;
  source?: string;
}

export interface CoinFeeInput {
  orderId: string;
  provider: string;
  gatewayId: string | null;
  providerTxnId: string | null;
  /** What the buyer was charged, so a fee larger than the charge can never be stored. */
  priceEgp: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

export async function recordCoinOrderFee(input: CoinFeeInput): Promise<CoinFeeOutcome> {
  // A sandbox or manual order has no gateway behind it: there is no fee to read, and zero would be
  // a claim rather than a fact.
  if (input.provider === 'sandbox' || input.provider === 'manual') {
    return { recorded: false, reason: 'not_a_provider_order' };
  }
  // The fee endpoint is keyed by the gateway's own transaction id. Without it there is nothing to
  // ask about, and the callback that carries it may still arrive.
  if (!input.providerTxnId) return { recorded: false, reason: 'no_transaction' };

  const gateway = await loadCoinGatewayCredentials({ provider: input.provider, gatewayId: input.gatewayId });
  if (!gateway) return { recorded: false, reason: 'no_gateway' };

  let actual;
  try {
    actual = await fetchActualGatewayFee(input.provider, input.providerTxnId, gateway.credentials);
  } catch (error) {
    // Provider down, key without Transactions: Read, path changed — all the same to us here: no
    // number, so nothing is written and the next reconcile tries again. The provider's own answer
    // travels back with the failure, because "provider_error" alone diagnoses nothing.
    const unavailable = error as { message?: string; detail?: { status?: number; body?: string; kind?: string } };
    const status = unavailable?.detail?.status;
    const body = unavailable?.detail?.body;
    const detail = [status ? `HTTP ${status}` : null, body ?? null, unavailable?.detail?.kind ?? null]
      .filter(Boolean)
      .join(' ');
    return {
      recorded: false,
      reason: 'provider_error',
      detail: (detail || unavailable?.message || 'provider call failed').slice(0, 200),
    };
  }

  const fee = Number(actual.fee);
  const vat = actual.vat === null ? 0 : Number(actual.vat);
  if (!Number.isFinite(fee) || fee < 0 || !Number.isFinite(vat) || vat < 0) {
    return { recorded: false, reason: 'fee_malformed' };
  }
  const total = round2(fee + vat);
  if (total > round2(input.priceEgp) + 0.005) {
    // The provider's components cannot exceed what was charged. Storing it would understate the
    // top-up's net, so the row stays unfilled and the mismatch is visible instead.
    return { recorded: false, reason: 'fee_exceeds_charge', fee: round2(fee), vat: round2(vat), total };
  }

  const { error } = await supabaseServer
    .from('coin_orders')
    .update({
      gateway_fee: round2(fee),
      gateway_fee_vat: round2(vat),
      gateway_fee_source: actual.source,
      gateway_fee_fetched_at: new Date().toISOString(),
    })
    .eq('id', input.orderId)
    .is('gateway_fee_source', null);

  if (error) return { recorded: false, reason: 'write_failed', fee: round2(fee), vat: round2(vat), total };

  return { recorded: true, fee: round2(fee), vat: round2(vat), total, source: actual.source };
}

/** Never let a fee lookup fail the credit it belongs to: the money has already moved. */
export async function recordCoinOrderFeeQuietly(input: CoinFeeInput): Promise<CoinFeeOutcome | null> {
  try {
    return await recordCoinOrderFee(input);
  } catch {
    return null;
  }
}
