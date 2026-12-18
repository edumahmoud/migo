import { toCents } from './statement';

/**
 * The coins rail, as the income statement needs it.
 *
 * Coins are their own money rail: no course order, no ledger row, so the finance page reads
 * `coin_orders` directly. Two facts have to survive that reading:
 *
 *   - revenue is what was DELIVERED (`credited`), not what was attempted;
 *   - the fee is the gateway's own figure. When an order has no fee yet, the honest statement is
 *     "fees are not read for N top-ups", never 0.00 — a zero reads as fact, and a net that quietly
 *     assumes zero fees is exactly the overstated profit this work started from.
 */

export interface CoinOrderRowLike {
  price_egp: number | string;
  gateway_fee: number | string | null;
  gateway_fee_vat: number | string | null;
  gateway_fee_source: string | null;
  status: string;
  provider_txn_id: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface CoinRevenue {
  /** What buyers paid, in piastres, for the top-ups that were delivered in this period. */
  grossC: number;
  /** The fees the gateways themselves reported, in piastres. Only the ones already read. */
  feeC: number;
  /** gross − fee, in piastres: a ceiling while any fee is unread. */
  netC: number;
  count: number;
  /** Delivered top-ups whose fee the gateway has not answered for yet. */
  missingFees: number;
  /** Paid at the gateway but never delivered — the number that must never be above zero. */
  stranded: number;
  /** True when `netC` is a ceiling because at least one fee is unread. */
  feesUnread: boolean;
}

export function summarizeCoinRevenue(rows: CoinOrderRowLike[]): CoinRevenue {
  let grossC = 0;
  let feeC = 0;
  let count = 0;
  let missingFees = 0;
  let stranded = 0;

  for (const row of rows) {
    const hasPayment = !!row.provider_txn_id || !!row.paid_at;
    if (row.status === 'cancelled' && hasPayment) stranded += 1;
    if (row.status !== 'credited') continue;

    count += 1;
    grossC += toCents(row.price_egp);
    // A source of NULL means nobody has asked the gateway yet, or it has not answered. Either way
    // there is no figure to subtract, and the row is counted instead of being treated as free.
    if (row.gateway_fee_source === null || row.gateway_fee_source === undefined) {
      missingFees += 1;
      continue;
    }
    feeC += toCents(row.gateway_fee) + toCents(row.gateway_fee_vat);
  }

  return {
    grossC,
    feeC,
    netC: grossC - feeC,
    count,
    missingFees,
    stranded,
    feesUnread: missingFees > 0,
  };
}
