import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/join-subject/route.ts', 'utf8');
const UI = readFileSync('src/components/shared/subjects-section.tsx', 'utf8');

describe('join-subject — paid courses go through the order + payment path (v256)', () => {
  test('the route decides through decideJoinByCode', () => {
    expect(ROUTE).toContain('decideJoinByCode(');
  });

  test('the price it decides on is the effective one, plans included (v257)', () => {
    expect(ROUTE).toContain('effectiveJoinPrice(');
    expect(ROUTE).toContain('subject_subscription_plans');
  });

  test('a paid course still gets a preview, so the pay button can appear', () => {
    // The old v72 gate answered 403 before the search branch could return a
    // preview, which left the pay path unreachable for a paid course.
    expect(ROUTE).not.toContain('يجب اشتراكاً مدفوعاً');
    expect(ROUTE).toContain('price: joinPrice');
  });

  test('a paid course answers requires_payment instead of enrolling', () => {
    expect(ROUTE).toContain('requires_payment: true');
    expect(ROUTE).toContain('402');
  });

  test('the join-by-code dialog opens the payment dialog for a paid order', () => {
    expect(UI).toContain('requires_payment');
    expect(UI).toContain("fetch('/api/student/orders'");
  });
});
