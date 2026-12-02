import { describe, expect, test } from 'bun:test';
import { splitWithGatewayFee } from '../gateway-fee-split';

const base = { price: 450, ratePct: 20, fixed: 10, fee: 15.375 };

describe('gateway fee deducted from the paid price', () => {
  test('teacher bears 100%: commission is taken on price minus fee', () => {
    const r = splitWithGatewayFee({ ...base, teacherSharePct: 100 });
    expect(r.gatewayFee).toBe(15.38);
    expect(r.gatewayFeeTeacher).toBe(15.38);
    expect(r.gatewayFeePlatform).toBe(0);
    expect(r.teacherShare).toBe(337.7);
    expect(r.platformShare).toBe(96.92);
  });
  test('teacher bears 0%: teacher keeps the same as without a fee, platform absorbs it', () => {
    const r = splitWithGatewayFee({ ...base, teacherSharePct: 0 });
    expect(r.teacherShare).toBe(350);
    expect(r.platformShare).toBe(84.62);
  });
  test('partial share', () => {
    const r = splitWithGatewayFee({ ...base, teacherSharePct: 50 });
    expect(r.gatewayFeeTeacher).toBe(7.69);
    expect(r.gatewayFeePlatform).toBe(7.69);
    expect(r.teacherShare + r.platformShare + r.gatewayFee).toBeCloseTo(450, 2);
  });
  test('teacher + platform + fee always equals the price paid', () => {
    for (const share of [0, 25, 50, 75, 100]) {
      for (const price of [100, 450, 999.99]) {
        const r = splitWithGatewayFee({ price, ratePct: 20, fixed: 10, fee: price * 0.0275 + 3, teacherSharePct: share });
        expect(Math.round((r.teacherShare + r.platformShare + r.gatewayFee) * 100) / 100).toBe(price);
      }
    }
  });
});
