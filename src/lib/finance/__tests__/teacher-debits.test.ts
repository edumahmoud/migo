import { describe, expect, it } from 'bun:test';
import { applyDebitsFifo, feeBorneByTeacher, fromCents } from '../teacher-debits';

describe('teacher-debits', () => {
  it('the fee is whatever the teacher part carries above his share', () => {
    expect(feeBorneByTeacher(318.4, 304.4)).toBe(1400); // 14.00 EGP in piastres
  });

  it('a platform-borne fee books nothing', () => {
    expect(feeBorneByTeacher(304.4, 304.4)).toBe(0);
    expect(feeBorneByTeacher(304.4, 310)).toBe(0); // never negative
  });

  it('a partial refund books its proportional fee', () => {
    // 200 of a 400 sale: share 152.20, teacher part 159.20 -> 7.00
    expect(feeBorneByTeacher(159.2, 152.2)).toBe(700);
  });

  it('a payout smaller than the debt applies what it can and leaves the rest', () => {
    const plan = applyDebitsFifo([{ id: 'd1', amountCents: 1400, remainingCents: 1400 }], 500);
    expect(plan).toEqual([{ id: 'd1', appliedCents: 500, cleared: false }]);
  });

  it('oldest debits are cleared first', () => {
    const plan = applyDebitsFifo([
      { id: 'old', amountCents: 1400, remainingCents: 1400 },
      { id: 'new', amountCents: 700, remainingCents: 700 },
    ], 2000);
    expect(plan[0]).toEqual({ id: 'old', appliedCents: 1400, cleared: true });
    expect(plan[1]).toEqual({ id: 'new', appliedCents: 600, cleared: false });
  });

  it('a payout larger than every debit clears them all and stops', () => {
    const plan = applyDebitsFifo([{ id: 'd1', amountCents: 1400, remainingCents: 1400 }], 100000);
    expect(plan).toEqual([{ id: 'd1', appliedCents: 1400, cleared: true }]);
  });

  it('no debits means nothing to apply', () => {
    expect(applyDebitsFifo([], 5000)).toEqual([]);
  });

  it('fromCents keeps money exact', () => {
    expect(fromCents(1400)).toBe(14);
    expect(fromCents(31840)).toBe(318.4);
  });
});
