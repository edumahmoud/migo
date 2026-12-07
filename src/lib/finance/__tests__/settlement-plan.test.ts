import { describe, expect, it } from 'bun:test';
import { pickWholeEntries, splitSettlement } from '../settlement-plan';
import { netShareAfterRefunds } from '../payout-netting';
import { buildStatement } from '../teacher-statement';

/**
 * The settlement must take the debt off the transfer only. If the withheld part
 * stayed in the ledger it would become claimable again once the debt closes, and
 * the teacher would be paid twice for the same refund.
 *
 * These tests model the whole flow with the production functions: eligibility
 * netting, the settlement split, and the statement's own reconciliation check.
 */

interface Sale { id: string; teacher_share: number; gross_amount: number; refunds: number[] }

const cents = (n: number) => Math.round(n * 100);
const money = (c: number) => Math.round(c) / 100;

/** What the payout layer can pay right now: each sale's share net of its refunds. */
function eligibleFrom(sales: Sale[]): number {
  return sales.reduce((sum, s) => sum + cents(netShareAfterRefunds(s.teacher_share, s.gross_amount, s.refunds)), 0);
}

/** One settlement, the way the route runs it. */
function settle(input: { sales: Sale[]; requestedCents: number; openDebitCents: number }) {
  const entries = input.sales.map((s) => ({
    teacher_share: netShareAfterRefunds(s.teacher_share, s.gross_amount, s.refunds),
  }));
  const budget = Math.min(input.requestedCents, eligibleFrom(input.sales));
  const { picked, pickedCents } = pickWholeEntries(entries, budget);
  const split = splitSettlement({ grossCents: pickedCents, openDebitCents: input.openDebitCents });
  return {
    pickedCount: picked.length,
    ...split,
    openDebitAfter: Math.max(0, input.openDebitCents - split.withheldCents),
  };
}

describe('settlement split', () => {
  it('takes the debt off the transfer, not off the ledger', () => {
    const s = splitSettlement({ grossCents: cents(500), openDebitCents: cents(215) });
    expect(s.grossCents).toBe(cents(500));
    expect(s.withheldCents).toBe(cents(215));
    expect(s.transferCents).toBe(cents(285));
  });

  it('withholds nothing when the teacher owes nothing', () => {
    const s = splitSettlement({ grossCents: cents(700), openDebitCents: 0 });
    expect(s).toEqual({ grossCents: cents(700), withheldCents: 0, transferCents: cents(700) });
  });

  it('never withholds more than the settlement itself', () => {
    const s = splitSettlement({ grossCents: cents(8), openDebitCents: cents(215) });
    expect(s.withheldCents).toBe(cents(8));
    expect(s.transferCents).toBe(0);
  });

  it('keeps a small debt exact (8.00)', () => {
    const s = splitSettlement({ grossCents: cents(700), openDebitCents: cents(8) });
    expect(s.withheldCents).toBe(cents(8));
    expect(s.transferCents).toBe(cents(692));
  });
});

describe('whole-entry picking', () => {
  it('skips a row bigger than the budget instead of part-settling it', () => {
    const { picked, pickedCents } = pickWholeEntries(
      [{ teacher_share: 300 }, { teacher_share: 400 }],
      cents(500),
    );
    expect(picked.map((p) => p.teacher_share)).toEqual([300]);
    expect(pickedCents).toBe(cents(300));
  });

  it('takes every row that fits', () => {
    const { pickedCents } = pickWholeEntries(
      [{ teacher_share: 300 }, { teacher_share: 200 }],
      cents(500),
    );
    expect(pickedCents).toBe(cents(500));
  });
});

describe('the teacher is not paid twice for a refunded share', () => {
  // Sale 215 settled before the refund. The refund takes the whole share back and
  // books a 215 debt. A new sale of 500 then arrives.
  const history = {
    paidOutBefore: 215,
    entitled: 715 - 215, // earned 715, refunded 215
    sales: [
      { id: 's1', teacher_share: 215, gross_amount: 215, refunds: [215] },
      { id: 's2', teacher_share: 500, gross_amount: 500, refunds: [] },
    ],
  };

  it('500 settled against a 215 debt moves 285 and clears the whole ledger', () => {
    const out = settle({ sales: history.sales, requestedCents: cents(500), openDebitCents: cents(215) });
    expect(out.grossCents).toBe(cents(500));
    expect(out.withheldCents).toBe(cents(215));
    expect(out.transferCents).toBe(cents(285));
    expect(out.openDebitAfter).toBe(0);

    const received = history.paidOutBefore + money(out.transferCents);
    expect(received).toBe(history.entitled); // 500, not 715
  });

  it('leaves nothing claimable after the debt closes', () => {
    const out = settle({ sales: history.sales, requestedCents: cents(500), openDebitCents: cents(215) });
    // The sale that was paid out before the refund is gone; the 500 is consumed in full.
    const consumedIds = out.pickedCount;
    expect(consumedIds).toBe(1); // only s2 has anything left, and it is settled whole
    expect(money(out.grossCents)).toBe(500);
  });
});

describe('statement reconciliation', () => {
  const sale = (id: string, share: number, day: string) => ({
    id, status: 'paid', teacher_share: share, gross_amount: share, created_at: `2026-12-${day}T10:00:00Z`,
  });
  const refund = (id: string, part: number, day: string) => ({
    id, status: 'completed', teacher_part: part, amount: part, created_at: `2026-12-${day}T12:00:00Z`, completed_at: `2026-12-${day}T12:05:00Z`,
  });
  const payout = (id: string, amount: number, day: string) => ({
    id, status: 'completed', amount, created_at: `2026-12-${day}T18:00:00Z`, executed_at: `2026-12-${day}T18:00:00Z`,
  });

  it('teacher B before the settlement: owes 215 and the check still agrees', () => {
    const s = buildStatement({
      month: '2026-12',
      sales: [sale('s1', 215, '06')],
      refunds: [refund('r1', 215, '06')],
      payouts: [payout('p1', 215, '06')],
      openDebits: 215,
      eligible: 0,
    });
    expect(s.totals.closing).toBe(-215);
    expect(s.check.ok).toBe(true);
  });

  it('teacher B after the settlement: closes at zero, nothing payable', () => {
    const s = buildStatement({
      month: '2026-12',
      sales: [sale('s1', 215, '06'), sale('s2', 500, '07')],
      refunds: [refund('r1', 215, '06')],
      payouts: [payout('p1', 215, '06'), payout('p2', 285, '07')],
      openDebits: 0, // the 215 was cleared by withholding it from the transfer
      eligible: 0, // the whole 500 was consumed from the ledger
    });
    expect(s.totals.closing).toBe(0);
    expect(s.totals.payable).toBe(0);
    expect(s.check.ok).toBe(true);
  });

  it('700 / 420 with nothing refunded yet, no debt', () => {
    const out = settle({
      sales: [{ id: 's1', teacher_share: 700, gross_amount: 1000, refunds: [] }],
      requestedCents: cents(700),
      openDebitCents: 0,
    });
    expect(money(out.grossCents)).toBe(700);
    expect(money(out.transferCents)).toBe(700);
  });

  it('700 / 420 after the refund window, no debt', () => {
    // Sale gross 1000, share 700. A completed refund of 400 takes 280 back.
    const out = settle({
      sales: [{ id: 's1', teacher_share: 700, gross_amount: 1000, refunds: [400] }],
      requestedCents: cents(420),
      openDebitCents: 0,
    });
    expect(money(out.grossCents)).toBe(420);
    expect(money(out.transferCents)).toBe(420);
  });

  it('a full refund leaves nothing to settle', () => {
    const out = settle({
      sales: [{ id: 's1', teacher_share: 700, gross_amount: 1000, refunds: [1000] }],
      requestedCents: cents(700),
      openDebitCents: 0,
    });
    expect(out.grossCents).toBe(0);
    expect(out.transferCents).toBe(0);
    expect(out.pickedCount).toBe(0);
  });
});
