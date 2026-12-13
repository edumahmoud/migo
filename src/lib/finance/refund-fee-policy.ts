/**
 * Does a refunded payment still cost us the gateway fee? One answer per gateway.
 *
 * The statement used to answer "yes" for everyone: a reversed order kept its fee as a
 * loss, on the assumption that the gateway charges the original payment and never gives
 * the fee back. That is not one fact, it is a fact per gateway, so each gateway's answer
 * is recorded here with the evidence behind it.
 *
 * An unknown gateway takes the conservative answer, 'charged': we do not claim a fee came
 * back until that gateway's terms or a settlement line say so.
 *
 * Scope: whole-order reversals, a ledger row in status 'refunded' or 'reversed'. A partial
 * refund sits on a row that is still 'paid'; that payment stands, and no gateway has told
 * us what a partly refunded payment costs, so a partial refund keeps its fee charged.
 */
export type RefundFeePolicy = 'not_charged' | 'charged';

export interface RefundFeeBasis {
  policy: RefundFeePolicy;
  /** Why, in the gateway's own words where we have them. */
  quote?: string;
  sources?: readonly string[];
  recordedAt?: string;
  /** What is still unchecked, and what would settle it. */
  open?: string;
}

export const REFUND_FEE_BASIS: Record<string, RefundFeeBasis> = {
  kashier: {
    policy: 'not_charged',
    quote: 'Refunded and failed payments are not charged.',
    sources: ['https://www.kashier.io/faqs', 'https://www.kashier.io/pricing'],
    recordedAt: '2026-12-13',
    open: 'Their test mode does carry real fees: our own sandbox ledger rows recorded 5.70 and 5.50 in gateway_fee, read from their API. So one test refund after they grant the refund permission settles whether the fee comes back on a refunded payment. No settlement report with a refunded transaction has been seen yet.',
  },
  paymob: {
    policy: 'charged',
    // Their refund documentation and their Terms say nothing about fees on a refund.
    sources: [
      'https://developers.paymob.com/paymob-docs/payments-and-features/managing-payments/refund',
      'https://paymob.com/support/Terms',
    ],
    recordedAt: '2026-12-13',
    open: 'No statement either way, and their test mode charges no fees at all (transactions 593809492 and 593245227 both show Total Fees 0), so a test-mode refund cannot answer it. A live settlement statement carrying a refunded transaction is what would settle it.',
  },
};

/** An unknown gateway keeps its fee as a cost until its terms or a settlement line say otherwise. */
export const REFUND_FEE_DEFAULT: RefundFeePolicy = 'charged';

const isPolicy = (v: string | undefined): v is RefundFeePolicy => v === 'charged' || v === 'not_charged';

/**
 * The policy for one gateway, read in this order: a per-gateway environment override
 * (REFUND_FEE_POLICY_KASHIER=charged), a blanket override (REFUND_FEE_POLICY=not_charged),
 * the recorded basis, then the conservative default. Read on every call, so a switch is an
 * environment change and not a different code path.
 */
export function refundFeePolicyFor(provider?: string | null): RefundFeePolicy {
  const key = (provider ?? '').trim().toLowerCase();
  if (key) {
    const perGateway = process.env[`REFUND_FEE_POLICY_${key.toUpperCase()}`];
    if (isPolicy(perGateway)) return perGateway;
  }
  const blanket = process.env.REFUND_FEE_POLICY;
  if (isPolicy(blanket)) return blanket;
  const entry = key ? REFUND_FEE_BASIS[key] : undefined;
  return entry ? entry.policy : REFUND_FEE_DEFAULT;
}

/** True when a refunded payment still costs its gateway fee. */
export const refundFeeIsLost = (provider?: string | null): boolean => refundFeePolicyFor(provider) === 'charged';
