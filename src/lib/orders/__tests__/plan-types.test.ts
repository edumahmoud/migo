import { expect, test } from 'bun:test';
import { hasRepeatedStandardPlan, nextPlanType, type PlanType } from '../plan-types';
import ar from '@/i18n/messages/ar.json';
import en from '@/i18n/messages/en.json';

const plans = (...types: PlanType[]) => types.map((period_type) => ({ period_type }));

test('any number of custom plans can accompany the three standard plans', () => {
  const combined = plans('monthly', 'term', 'yearly', ...Array<PlanType>(12).fill('custom'));
  expect(hasRepeatedStandardPlan(combined)).toBe(false);
  expect(nextPlanType(combined)).toBe('custom');
  expect(nextPlanType(plans('monthly', 'custom', 'custom'))).toBe('term');
});

test('monthly, term and yearly cannot repeat', () => {
  for (const type of ['monthly', 'term', 'yearly'] as const) {
    expect(hasRepeatedStandardPlan(plans('custom', type, 'custom', type))).toBe(true);
  }
});

test('the bilingual duplicate message explicitly allows multiple custom plans', () => {
  expect(ar.subjectsSection.planDuplicateType).toContain('أكثر من خطة مخصصة');
  expect(en.subjectsSection.planDuplicateType).toContain('multiple custom plans');
});
