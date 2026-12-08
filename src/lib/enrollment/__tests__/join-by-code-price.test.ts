import { describe, expect, it } from 'bun:test';
import { decideJoinByCode, effectiveJoinPrice } from '../join-by-code';

describe('effectiveJoinPrice (v257)', () => {
  it('uses the subject price when there are no plans', () => {
    expect(effectiveJoinPrice({ subjectPrice: 300 })).toBe(300);
    expect(effectiveJoinPrice({ subjectPrice: 0 })).toBe(0);
    expect(effectiveJoinPrice({ subjectPrice: null })).toBe(0);
  });

  it('uses the cheapest active plan, even when the subject price is 0', () => {
    expect(
      effectiveJoinPrice({ subjectPrice: 0, plans: [{ price: 500, is_active: true }, { price: 250, is_active: true }] }),
    ).toBe(250);
  });

  it('keeps a genuinely free plan free', () => {
    expect(effectiveJoinPrice({ subjectPrice: 300, plans: [{ price: 0, is_active: true }] })).toBe(0);
  });

  it('ignores inactive plans and falls back to the subject price', () => {
    expect(effectiveJoinPrice({ subjectPrice: 400, plans: [{ price: 900, is_active: false }] })).toBe(400);
  });

  it('treats a plan without the flag as active', () => {
    expect(effectiveJoinPrice({ subjectPrice: 0, plans: [{ price: 120 }] })).toBe(120);
  });

  it('survives junk prices', () => {
    expect(effectiveJoinPrice({ subjectPrice: Number.NaN, plans: [{ price: null }, { price: 'x' as unknown as number }] })).toBe(0);
  });
});

describe('decideJoinByCode on the effective price', () => {
  it('a 0 headline price with a paid plan still needs payment', () => {
    const price = effectiveJoinPrice({ subjectPrice: 0, plans: [{ price: 350, is_active: true }] });
    expect(decideJoinByCode({ price }).kind).toBe('payment_required');
  });

  it('a free plan still enrols directly', () => {
    const price = effectiveJoinPrice({ subjectPrice: 0, plans: [{ price: 0, is_active: true }] });
    expect(decideJoinByCode({ price }).kind).toBe('free_enroll');
  });
});
