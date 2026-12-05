import { describe, expect, it } from 'bun:test';
import { cairoMonth, isValidMonth, monthRange, previousMonth, reconcileMonth } from '../teacher-monthly';

// Cairo is UTC+2 in winter, UTC+3 under DST (Apr–Oct). The tests pin the
// winter boundary, which is the one a month-end refund can land on.

describe('teacher-monthly', () => {
  it('monthRange covers the whole calendar month', () => {
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });

  it('previousMonth rolls the year back', () => {
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-12')).toBe('2026-11');
  });

  it('isValidMonth rejects anything that is not YYYY-MM', () => {
    expect(isValidMonth('2026-12')).toBe(true);
    expect(isValidMonth('2026-13')).toBe(false);
    expect(isValidMonth('2026-1')).toBe(false);
    expect(isValidMonth(null)).toBe(false);
  });

  it('cairoMonth uses the Cairo calendar, not UTC', () => {
    // 2026-12-31 22:30 UTC is already 2026-01-01 00:30 in Cairo.
    expect(cairoMonth(new Date('2026-12-31T22:30:00Z'))).toBe('2027-01');
    expect(cairoMonth(new Date('2026-12-31T21:30:00Z'))).toBe('2026-12');
  });

  it('a fully refunded sale reconciles to zero', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [{ created_at: '2026-12-04T17:52:42Z', teacher_share: 304.4, gross_amount: 400, status: 'refunded' }],
      refunds: [{ created_at: '2026-12-04T17:57:07Z', amount: 400, teacher_part: 304.4, status: 'completed' }],
    });
    expect(out.earned).toBe(304.4);
    expect(out.gross).toBe(400);
    expect(out.refunds).toBe(304.4);
    expect(out.refundsGross).toBe(400);
    expect(out.refundCount).toBe(1);
    expect(out.net).toBe(0);
  });

  it('a refund that also puts the gateway fee on the teacher leaves a negative net', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [{ created_at: '2026-12-04T17:52:42Z', teacher_share: 304.4, gross_amount: 400, status: 'refunded' }],
      refunds: [{ created_at: '2026-12-04T17:57:07Z', amount: 400, teacher_part: 318.4, status: 'completed' }],
    });
    expect(out.net).toBe(-14);
  });

  it('splits a refund into the teacher share and the gateway fee the teacher bears', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [{ created_at: '2026-12-04T17:52:42Z', teacher_share: 304.4, gross_amount: 400, status: 'refunded' }],
      refunds: [{
        created_at: '2026-12-04T17:57:07Z', amount: 400, teacher_part: 318.4,
        teacher_fee: 14, status: 'completed',
      }],
    });
    expect(out.refunds).toBe(318.4);
    expect(out.refundShare).toBe(304.4);
    expect(out.refundFees).toBe(14);
    // The fee is inside teacher_part, never a second charge.
    expect(out.refundShare + out.refundFees).toBe(out.refunds);
    expect(out.net).toBe(-14);
  });

  it('a refund the platform performed carries no fee for the teacher', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [{ created_at: '2026-12-04T17:52:42Z', teacher_share: 304.4, gross_amount: 400, status: 'refunded' }],
      refunds: [{ created_at: '2026-12-04T17:57:07Z', amount: 400, teacher_part: 304.4, teacher_fee: 0, status: 'completed' }],
    });
    expect(out.refundFees).toBe(0);
    expect(out.refundShare).toBe(304.4);
    expect(out.net).toBe(0);
  });

  it('pending refunds do not contribute a fee to the month', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [],
      refunds: [{ created_at: '2026-12-03T09:00:00Z', amount: 150, teacher_part: 114, teacher_fee: 14, status: 'pending' }],
    });
    expect(out.refundFees).toBe(0);
    expect(out.refundShare).toBe(0);
    expect(out.pendingRefunds).toBe(114);
  });

  it('pending refunds are reported but not deducted', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [{ created_at: '2026-12-02T09:00:00Z', teacher_share: 100, gross_amount: 150, status: 'paid' }],
      refunds: [{ created_at: '2026-12-03T09:00:00Z', amount: 150, teacher_part: 100, status: 'pending' }],
    });
    expect(out.earned).toBe(100);
    expect(out.refunds).toBe(0);
    expect(out.pendingRefunds).toBe(100);
    expect(out.net).toBe(100);
  });

  it('ignores rows from other months and failed refunds', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [
        { created_at: '2026-11-30T20:00:00Z', teacher_share: 50, gross_amount: 60, status: 'paid' },
        { created_at: '2026-12-01T05:00:00Z', teacher_share: 200, gross_amount: 260, status: 'paid' },
      ],
      refunds: [
        { created_at: '2026-11-15T10:00:00Z', amount: 60, teacher_part: 50, status: 'completed' },
        { created_at: '2026-12-05T10:00:00Z', amount: 60, teacher_part: 50, status: 'failed' },
      ],
    });
    expect(out.earned).toBe(200);
    expect(out.refunds).toBe(0);
    expect(out.refundCount).toBe(0);
    expect(out.net).toBe(200);
  });

  it('adds up several rows without float drift', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [
        { created_at: '2026-12-02T09:00:00Z', teacher_share: 0.1, gross_amount: 0.2, status: 'paid' },
        { created_at: '2026-12-03T09:00:00Z', teacher_share: 0.2, gross_amount: 0.2, status: 'paid' },
      ],
      refunds: [],
    });
    expect(out.earned).toBe(0.3);
    expect(out.net).toBe(0.3);
  });

  it('a refund started in December and completed in January lands in January', () => {
    const out = reconcileMonth({
      month: '2027-01',
      ledger: [{ created_at: '2026-12-31T20:00:00Z', teacher_share: 304.4, gross_amount: 400, status: 'refunded' }],
      refunds: [{
        created_at: '2026-12-31T21:30:00Z',   // 23:30 Cairo, Dec 31
        completed_at: '2027-01-01T00:20:00Z', // 02:20 Cairo, Jan 1
        amount: 400, teacher_part: 318.4, status: 'completed',
      }],
    });
    expect(out.refundCount).toBe(1);
    expect(out.refunds).toBe(318.4);
    expect(out.net).toBe(-318.4); // December's earnings are not restated by January's refund

    const december = reconcileMonth({
      month: '2026-12',
      ledger: [{ created_at: '2026-12-31T20:00:00Z', teacher_share: 304.4, gross_amount: 400, status: 'refunded' }],
      refunds: [{
        created_at: '2026-12-31T21:30:00Z',
        completed_at: '2027-01-01T00:20:00Z',
        amount: 400, teacher_part: 318.4, status: 'completed',
      }],
    });
    expect(december.refundCount).toBe(0);
    expect(december.earned).toBe(304.4);
  });

  it('a completed refund without a completion date falls back to creation', () => {
    const out = reconcileMonth({
      month: '2026-12',
      ledger: [],
      refunds: [{ created_at: '2026-12-04T17:57:07Z', amount: 400, teacher_part: 318.4, status: 'completed' }],
    });
    expect(out.refunds).toBe(318.4);
  });

  it('empty month is all zeros', () => {
    const out = reconcileMonth({ month: '2026-12', ledger: [], refunds: [] });
    expect(out).toEqual({
      month: '2026-12', earned: 0, gross: 0, refunds: 0, refundShare: 0, refundFees: 0, refundsGross: 0, refundCount: 0, pendingRefunds: 0, net: 0,
    });
  });
});
