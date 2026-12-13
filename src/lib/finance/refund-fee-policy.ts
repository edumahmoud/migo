/**
 * Does a refunded payment still cost us the gateway fee?
 *
 * The statement used to answer yes: a reversed order kept its gateway fee as a
 * loss, on the assumption that the gateway charges the original payment and
 * never gives the fee back. Kashier's published terms say the opposite in their
 * own words — "Refunded and failed payments are not charged." — and their
 * pricing page repeats it: "Refunds and failed payments are not charged."
 *
 * So the answer now comes from one named assumption instead of being written
 * into the arithmetic. The settlement report is the only thing that can overrule
 * a published term: if one ever shows the fee was charged on a refunded payment,
 * set REFUND_FEE_POLICY=charged and every figure follows, with no maths rewritten.
 *
 * Scope: whole-order reversals, a ledger row in status 'refunded' or 'reversed'.
 * A partial refund sits on a row that is still 'paid'; that payment stands, and
 * their wording covers a refunded payment rather than a partly refunded one, so
 * a partial refund keeps its fee charged until a settlement line says otherwise.
 */
export type RefundFeePolicy = 'not_charged' | 'charged';

/** Where the answer comes from. Kept next to the switch so the basis travels with it. */
export const REFUND_FEE_BASIS = {
  provider: 'kashier',
  /** Their words, not a paraphrase. */
  quote: 'Refunded and failed payments are not charged.',
  sources: ['https://www.kashier.io/faqs', 'https://www.kashier.io/pricing'],
  recordedAt: '2026-12-13',
  verifiedAgainst: 'published terms only — no settlement report for a refunded payment yet',
} as const;

/**
 * 'not_charged' (the default): a refunded payment costs no gateway fee, so the
 * statement does not treat that fee as a loss and a teacher is never asked to
 * give back a fee the gateway returned.
 * 'charged': the old reading, for the day a settlement report disagrees.
 */
/** The default the code ships with. Change this or set REFUND_FEE_POLICY=charged. */
export const REFUND_FEE_DEFAULT: RefundFeePolicy = 'not_charged';

/**
 * True when a refunded payment still costs its gateway fee. Read on every call so the
 * switch is one environment variable and no deploy of a different code path.
 */
export const refundFeeIsLost = (): boolean =>
  ((process.env.REFUND_FEE_POLICY as RefundFeePolicy | undefined) ?? REFUND_FEE_DEFAULT) === 'charged';
