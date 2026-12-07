/**
 * How one settlement splits between the ledger and the transfer.
 *
 * The admin settles a gross amount out of the ledger. A teacher who owes us
 * (a refund of an already-settled share, or a gateway fee he bore) gets that
 * debt taken off the *transfer*, never off the ledger. The refund already took
 * that share out of eligibility, so a withheld-but-unsettled ledger row would
 * become claimable again the moment the debt closes, and the teacher would be
 * paid twice for the same refund.
 *
 * Every figure is handled in piastres so the split adds up exactly.
 */

const toCents = (n: number | string | null | undefined): number => Math.round(Number(n ?? 0) * 100);
const fromCents = (c: number): number => Math.round(c) / 100;

export interface SettlementSplit {
  /** What the settlement takes out of the ledger. */
  grossCents: number;
  /** The part of the gross that pays off a debt instead of being transferred. */
  withheldCents: number;
  /** What actually moves to the teacher. */
  transferCents: number;
}

/** Split one settlement: gross consumed from the ledger, debt withheld, cash out. */
export function splitSettlement(input: { grossCents: number; openDebitCents: number }): SettlementSplit {
  const gross = Math.max(0, Math.round(input.grossCents));
  const withheld = Math.min(Math.max(0, Math.round(input.openDebitCents)), gross);
  return { grossCents: gross, withheldCents: withheld, transferCents: gross - withheld };
}

/**
 * Pick ledger entries that fit inside the budget, whole.
 *
 * A ledger row can only be marked settled as a whole, so a row bigger than what
 * is left in the budget is skipped instead of being partly settled: settling the
 * whole row for part of its money silently deletes the rest from the teacher's
 * balance.
 */
export function pickWholeEntries<T extends { teacher_share: number | string }>(
  entries: T[],
  budgetCents: number,
): { picked: T[]; pickedCents: number } {
  let left = Math.max(0, Math.round(budgetCents));
  const picked: T[] = [];
  let pickedCents = 0;
  for (const entry of entries) {
    const shareC = toCents(entry.teacher_share);
    if (shareC <= 0 || shareC > left) continue;
    picked.push(entry);
    pickedCents += shareC;
    left -= shareC;
    if (left <= 0) break;
  }
  return { picked, pickedCents };
}

export { fromCents, toCents };
