import { describe, expect, it } from 'bun:test';
import { previewRefundRecovery } from '../refund-preview';

describe('previewRefundRecovery', () => {
  it('takes the full outstanding refund when the payout covers it', () => {
    expect(previewRefundRecovery([{ teacherPart: 50, teacherRecovered: 0 }], 600)).toBe(50);
  });

  it('never takes more than the payout can cover', () => {
    expect(previewRefundRecovery([{ teacherPart: 50, teacherRecovered: 0 }], 30)).toBe(30);
  });

  it('walks the refunds oldest first and stops when the payout is used up', () => {
    const rows = [
      { teacherPart: 20, teacherRecovered: 0 },
      { teacherPart: 20, teacherRecovered: 0 },
      { teacherPart: 20, teacherRecovered: 0 },
    ];
    expect(previewRefundRecovery(rows, 30)).toBe(30);
    expect(previewRefundRecovery(rows, 100)).toBe(60);
  });

  it('counts only the part still owed on a partially recovered refund', () => {
    expect(previewRefundRecovery([{ teacherPart: 50, teacherRecovered: 35 }], 100)).toBe(15);
  });

  it('skips refunds that are already fully recovered', () => {
    expect(previewRefundRecovery([{ teacherPart: 50, teacherRecovered: 50 }], 100)).toBe(0);
  });

  it('returns zero for no refunds or a non-positive payout', () => {
    expect(previewRefundRecovery([], 100)).toBe(0);
    expect(previewRefundRecovery([{ teacherPart: 50, teacherRecovered: 0 }], 0)).toBe(0);
  });
});
