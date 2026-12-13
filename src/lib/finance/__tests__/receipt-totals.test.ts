import { describe, expect, it } from 'bun:test';
import { adminReceiptTotals } from '../receipt-totals';

// The two December 2026 rows, exactly as stored: the Kashier fee was posted after the
// row was priced, so platform_share still carries it.
const tx5565791862 = {
  gross_amount: 950, teacher_share: 702.5, platform_share: 247.5,
  gateway_fee: 5.7, gateway_fee_mode: 'deducted', gateway_fee_teacher: 0, gateway_fee_platform: 5.7,
};
const tx5565791858 = {
  gross_amount: 600, teacher_share: 440, platform_share: 160,
  gateway_fee: 5.7, gateway_fee_mode: 'deducted', gateway_fee_teacher: 0, gateway_fee_platform: 5.7,
};

describe('admin receipt totals', () => {
  it('prints the commission the platform charged and the amount it keeps (TX-5565791862)', () => {
    const t = adminReceiptTotals(tx5565791862);
    expect(t.grossAmount).toBe(950);
    expect(t.teacherShare).toBe(702.5);
    expect(t.gatewayFee).toEqual({ total: 5.7, teacher: 0, platform: 5.7 });
    expect(t.platformCommission).toBe(247.5); // not 253.20
    expect(t.platformShare).toBe(241.8);      // what the platform actually keeps
    // The printed lines add up to the gross.
    expect(t.teacherShare + t.platformShare + (t.gatewayFee?.total ?? 0)).toBe(950);
  });

  it('prints the second production row the same way', () => {
    const t = adminReceiptTotals(tx5565791858);
    expect(t.platformCommission).toBe(160);
    expect(t.platformShare).toBe(154.3);
    expect(t.teacherShare + t.platformShare + (t.gatewayFee?.total ?? 0)).toBe(600);
  });

  it('does not take the fee out twice when the row was priced net of it', () => {
    const t = adminReceiptTotals({
      gross_amount: 450, teacher_share: 200, platform_share: 238.4,
      gateway_fee: 11.6, gateway_fee_mode: 'deducted', gateway_fee_teacher: 0, gateway_fee_platform: 11.6,
    });
    expect(t.platformCommission).toBe(250);
    expect(t.platformShare).toBe(238.4);
    expect(t.teacherShare).toBe(200);
  });

  it('leaves a row with no fee split on the simple totals', () => {
    const t = adminReceiptTotals({
      gross_amount: 400, teacher_share: 280, platform_share: 120,
      gateway_fee: 0, gateway_fee_mode: null, gateway_fee_teacher: 0, gateway_fee_platform: 0,
    });
    expect(t.gatewayFee).toBeUndefined();
    expect(t.platformCommission).toBeUndefined();
    expect(t.platformShare).toBe(120);
    expect(t.teacherShare).toBe(280);
  });
});
