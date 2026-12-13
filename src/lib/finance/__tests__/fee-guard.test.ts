import { describe, expect, test } from 'bun:test';
import { assessFeeSetting, platformFeeSharePercent, FEE_GUARD_EXAMPLE_GROSS } from '../fee-guard';

describe('the fee guard', () => {
  test('the example is 1000 EGP', () => {
    expect(FEE_GUARD_EXAMPLE_GROSS).toBe(1000);
  });

  test('a healthy setting passes and names the platform net', () => {
    // 15% commission = 150 platform share; gateway 2.75% = 27.50, platform carries 25% of it = 6.88
    const out = assessFeeSetting({ commissionPercent: 15, gatewayFeePercent: 2.75, platformFeeSharePercent: 25 });
    expect(out.platformGross).toBe(150);
    expect(out.platformFee).toBe(6.88);
    expect(out.platformNet).toBe(143.12);
    expect(out.ok).toBe(true);
    expect(out.message).toContain('143.12');
  });

  test('a setting that loses money is refused and says how much per sale', () => {
    // 1% commission = 10 platform share; the platform carries the whole 3% fee = 30
    const out = assessFeeSetting({ commissionPercent: 1, gatewayFeePercent: 3, platformFeeSharePercent: 100 });
    expect(out.platformNet).toBe(-20);
    expect(out.ok).toBe(false);
    expect(out.message).toContain('20.00');
    expect(out.message).toContain('بتخسر');
  });

  test('break-even exactly at zero is not ok: the platform cannot earn nothing', () => {
    const out = assessFeeSetting({ commissionPercent: 3, gatewayFeePercent: 3, platformFeeSharePercent: 100 });
    expect(out.platformNet).toBe(0);
    expect(out.ok).toBe(false);
  });

  test('the teacher fee share percent is the inverse of the platform share', () => {
    expect(platformFeeSharePercent(100)).toBe(0);
    expect(platformFeeSharePercent(0)).toBe(100);
    expect(platformFeeSharePercent(75)).toBe(25);
    expect(platformFeeSharePercent(null)).toBe(100);
  });

  test('a teacher carrying the whole fee never costs the platform', () => {
    const out = assessFeeSetting({ commissionPercent: 1, gatewayFeePercent: 5, gatewayFeeShareTeacherPercent: 100 });
    expect(out.platformFee).toBe(0);
    expect(out.ok).toBe(true);
  });

  test('missing numbers are treated as zero, never as NaN', () => {
    const out = assessFeeSetting({ commissionPercent: null });
    expect(Number.isFinite(out.platformNet)).toBe(true);
    expect(out.ok).toBe(false);
  });
});
