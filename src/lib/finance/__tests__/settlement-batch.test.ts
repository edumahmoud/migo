import { describe, expect, it } from 'bun:test';
import { pickWholeEntries, splitSettlement } from '../settlement-plan';
import { netShareAfterRefunds } from '../payout-netting';

/**
 * Bulk settlement and the automatic payout follow the same rule as the single
 * settlement: the ledger is consumed in full and the teacher's debt comes off
 * the transfer only. A teacher whose whole balance is consumed by the debt is
 * skipped with a reason instead of being "paid" zero.
 */

const cents = (n: number) => Math.round(n * 100);
const money = (c: number) => Math.round(c) / 100;

interface TeacherBatchInput {
  teacher: string;
  shares: number[]; // net teacher share per unsettled sale
  openDebit: number;
  requested: number;
}

function planFor(input: TeacherBatchInput) {
  const entries = input.shares.map((s) => ({ teacher_share: s }));
  const { picked, pickedCents } = pickWholeEntries(entries, cents(input.requested));
  const split = splitSettlement({ grossCents: pickedCents, openDebitCents: cents(input.openDebit) });
  return {
    skipped: pickedCents === 0 || split.transferCents <= 0,
    gross: money(split.grossCents),
    withheld: money(split.withheldCents),
    transfer: money(split.transferCents),
    remainingLedger: money(cents(input.shares.reduce((a, b) => a + b, 0)) - split.grossCents),
  };
}

describe('bulk settlement with a mixed batch', () => {
  const batch = [
    // owes 215, has 500 available -> transfers 285, consumes 500
    { teacher: 'with-debt', shares: [500], openDebit: 215, requested: 500 },
    // owes nothing -> transfers everything
    { teacher: 'no-debt', shares: [400, 300], openDebit: 0, requested: 700 },
    // the whole balance is consumed by the debt -> skipped, no zero transfer
    { teacher: 'all-debt', shares: [215], openDebit: 215, requested: 215 },
    // small debt, exact split
    { teacher: 'small-debt', shares: [700], openDebit: 8, requested: 700 },
  ];
  const plans = batch.map((b) => ({ ...b, plan: planFor(b) }));

  it('withholds the debt from the transfer and consumes the whole ledger', () => {
    const p = plans[0].plan;
    expect(p).toEqual({ skipped: false, gross: 500, withheld: 215, transfer: 285, remainingLedger: 0 });
  });

  it('leaves a teacher with no debt untouched', () => {
    const p = plans[1].plan;
    expect(p.transfer).toBe(700);
    expect(p.withheld).toBe(0);
    expect(p.remainingLedger).toBe(0);
  });

  it('skips the teacher whose balance is all debt instead of transferring zero', () => {
    const p = plans[2].plan;
    expect(p.skipped).toBe(true);
    expect(p.transfer).toBe(0);
  });

  it('keeps a small debt exact', () => {
    const p = plans[3].plan;
    expect(p.withheld).toBe(8);
    expect(p.transfer).toBe(692);
  });

  it('a row bigger than the budget stays in the balance, whole', () => {
    const p = planFor({ teacher: 'big-row', shares: [600, 300], openDebit: 0, requested: 500 });
    expect(p.gross).toBe(300); // 600 does not fit in 500 and is not part-settled
    expect(p.transfer).toBe(300);
    expect(p.remainingLedger).toBe(600);
  });
});

describe('automatic payout with a debt', () => {
  // The preview sends the net and consumes the gross, so the same arithmetic as
  // a manual settlement: amount = eligible - debt, ledger = eligible.
  const auto = (shares: number[], openDebit: number) => {
    const grossCents = shares.reduce((a, s) => a + cents(s), 0);
    const split = splitSettlement({ grossCents, openDebitCents: cents(openDebit) });
    return {
      amount: money(split.transferCents),
      withheld: money(split.withheldCents),
      linkedTarget: money(split.grossCents),
      eligible: grossCents > 0,
      payable: split.transferCents,
    };
  };

  it('500 with a 215 debt sends 285 and links the whole 500', () => {
    const a = auto([500], 215);
    expect(a.amount).toBe(285);
    expect(a.withheld).toBe(215);
    expect(a.linkedTarget).toBe(500);
    expect(a.payable).toBeGreaterThan(0);
  });

  it('a balance fully consumed by the debt is not sent', () => {
    const a = auto([215], 215);
    expect(a.payable).toBe(0);
  });

  it('no debt sends everything', () => {
    const a = auto([700], 0);
    expect(a.amount).toBe(700);
    expect(a.withheld).toBe(0);
  });
});

describe('old cases still hold', () => {
  it('700 / 420 before the window', () => {
    expect(netShareAfterRefunds(700, 1000, [])).toBe(700);
  });
  it('700 / 420 after the window', () => {
    expect(netShareAfterRefunds(700, 1000, [400])).toBe(420);
  });
  it('a full refund leaves nothing', () => {
    expect(netShareAfterRefunds(700, 1000, [1000])).toBe(0);
  });
  it('a debt of 8 comes off the transfer exactly', () => {
    const s = splitSettlement({ grossCents: cents(700), openDebitCents: cents(8) });
    expect(money(s.transferCents)).toBe(692);
  });
});
