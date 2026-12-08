import { describe, test, expect } from 'bun:test';
import {
  allocateSessionDeductedFees,
  sessionFeeTotal,
  singleOrderDeductedFees,
  type DeductedFeeSnapshot,
} from '@/lib/fees/session-fee-allocation';

// The live catalog row: Paymob card fee = 2.75% + 3 EGP, deducted from the price.
const paymob = (base: number, amount: number): DeductedFeeSnapshot => ({
  code: 'paymob',
  fee_kind: 'percentage',
  value: 2.75,
  fixed_value: 3,
  base_amount: base,
  calculated_amount: amount,
});

const sum = (rows: Array<{ calculatedAmount: number }>) =>
  Math.round(rows.reduce((s, r) => s + r.calculatedAmount, 0) * 100) / 100;

describe('sessionFeeTotal', () => {
  test('the gateway fee on one transaction: 2.75% + 3', () => {
    expect(sessionFeeTotal(paymob(400, 14), 400)).toBe(14);
    expect(sessionFeeTotal(paymob(300, 11.25), 300)).toBe(11.25);
    expect(sessionFeeTotal(paymob(700, 0), 700)).toBe(22.25);
  });
});

describe('allocateSessionDeductedFees', () => {
  test('a single order keeps its own fee: 400 -> 14.00, nothing to change', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(400, 14)] },
    ])!;
    expect(out).toEqual([{ orderId: 'a', code: 'paymob', calculatedAmount: 14, previousAmount: 14 }]);
  });

  test('400 + 300 -> 14.00 and 8.25, total 22.25 (the 3 EGP is charged once, on the larger order)', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(400, 14)] },
      { orderId: 'b', deducted: [paymob(300, 11.25)] },
    ])!;
    expect(out).not.toBeNull();
    const a = out.find((r) => r.orderId === 'a')!;
    const b = out.find((r) => r.orderId === 'b')!;
    expect(a.calculatedAmount).toBe(14);      // the larger order keeps its own 14.00
    expect(a.previousAmount).toBe(14);
    expect(b.calculatedAmount).toBe(8.25);    // 300 x 2.75%, no fixed part
    expect(b.previousAmount).toBe(11.25);
    expect(sum(out)).toBe(22.25);
    expect(sum(out)).toBe(sessionFeeTotal(paymob(700, 0), 700));
  });

  test('the recorded session total always equals the formula on the transaction amount', () => {
    const cases = [
      [400],
      [300],
      [400, 300],
      [100, 100, 100],
      [33.33, 33.33],
      [19.99, 0.01],
      [250, 250, 250, 250],
    ];
    for (const bases of cases) {
      const orders = bases.map((base, i) => ({
        orderId: `o${i}`,
        deducted: [paymob(base, Math.round((base * 0.0275 + 3) * 100) / 100)],
      }));
      const out = allocateSessionDeductedFees(orders)!;
      expect(out).not.toBeNull();
      const totalBase = Math.round(bases.reduce((s, b) => s + b, 0) * 100) / 100;
      const expected = sessionFeeTotal(paymob(totalBase, 0), totalBase);
      const recorded = orders.length === 1 ? orders[0].deducted[0].calculated_amount : sum(out);
      expect(recorded).toBe(expected);
    }
  });

  test('100 + 100 + 100 -> 5.75, 2.75, 2.75: on a tie the fixed part goes to the older order', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(100, 5.75)] },
      { orderId: 'b', deducted: [paymob(100, 5.75)] },
      { orderId: 'c', deducted: [paymob(100, 5.75)] },
    ])!;
    expect(out.map((r) => [r.orderId, r.calculatedAmount])).toEqual([
      ['a', 5.75],
      ['b', 2.75],
      ['c', 2.75],
    ]);
    expect(sum(out)).toBe(11.25);
  });

  test('the fixed part follows the largest order even when it is not first', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'small', deducted: [paymob(150, 7.13)] },
      { orderId: 'big', deducted: [paymob(550, 18.13)] },
    ])!;
    expect(out.find((r) => r.orderId === 'small')!.calculatedAmount).toBe(4.13); // 150 x 2.75%
    expect(out.find((r) => r.orderId === 'big')!.calculatedAmount).toBe(18.12);  // 22.25 - 4.13
    expect(sum(out)).toBe(22.25); // 700 x 2.75% + 3
  });

  test('the cheaper course never carries a higher fee than the dearer one', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(400, 14)] },
      { orderId: 'b', deducted: [paymob(300, 11.25)] },
    ])!;
    const a = out.find((r) => r.orderId === 'a')!.calculatedAmount;
    const b = out.find((r) => r.orderId === 'b')!.calculatedAmount;
    expect(a).toBeGreaterThan(b);
  });

  test('rounding stays exact on odd bases: 33.33 + 33.33', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(33.33, 3.92)] },
      { orderId: 'b', deducted: [paymob(33.33, 3.92)] },
    ])!;
    expect(sum(out)).toBe(4.83); // round(66.66 x 2.75%) + 3
    expect(out.find((r) => r.orderId === 'a')!.calculatedAmount).toBe(3.91); // anchor absorbs the piastre
    expect(out.find((r) => r.orderId === 'b')!.calculatedAmount).toBe(0.92);
  });

  test('a code present on only one order is left untouched', () => {
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(400, 14)] },
      { orderId: 'b', deducted: [] },
    ])!;
    expect(out).toEqual([{ orderId: 'a', code: 'paymob', calculatedAmount: 14, previousAmount: 14 }]);
  });

  test('no deducted fees at all -> empty allocation', () => {
    expect(allocateSessionDeductedFees([{ orderId: 'a', deducted: [] }])).toEqual([]);
  });

  test('flat fees are charged once per session', () => {
    const flat = (base: number, amount: number): DeductedFeeSnapshot => ({
      code: 'flat_fee', fee_kind: 'flat', value: 5, fixed_value: 0, base_amount: base, calculated_amount: amount,
    });
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [flat(100, 5)] },
      { orderId: 'b', deducted: [flat(200, 5)] },
    ])!;
    expect(sum(out)).toBe(5);
    expect(out.find((r) => r.orderId === 'b')!.calculatedAmount).toBe(5);
  });

  test('two different deducted codes are allocated independently', () => {
    const other: DeductedFeeSnapshot = {
      code: 'other_gateway', fee_kind: 'percentage', value: 1, fixed_value: 1, base_amount: 300, calculated_amount: 4,
    };
    const out = allocateSessionDeductedFees([
      { orderId: 'a', deducted: [paymob(400, 14)] },
      { orderId: 'b', deducted: [paymob(300, 11.25), other] },
    ])!;
    expect(sum(out.filter((r) => r.code === 'paymob'))).toBe(22.25);
    const otherRows = out.filter((r) => r.code === 'other_gateway');
    expect(otherRows.length).toBe(1);
    expect(otherRows[0].calculatedAmount).toBe(4); // alone on its order -> unchanged
  });
});

describe('singleOrderDeductedFees', () => {
  test('restores an order to its own formula: 400 -> 14.00 after leaving a session', () => {
    // the order had been reduced to 11.00 while it shared a session
    const out = singleOrderDeductedFees({ orderId: 'a', deducted: [paymob(400, 11)] });
    expect(out).toEqual([{ orderId: 'a', code: 'paymob', calculatedAmount: 14, previousAmount: 11 }]);
  });

  test('an untouched order reports no change', () => {
    const out = singleOrderDeductedFees({ orderId: 'a', deducted: [paymob(400, 14)] });
    expect(out[0].calculatedAmount).toBe(out[0].previousAmount);
  });
});
