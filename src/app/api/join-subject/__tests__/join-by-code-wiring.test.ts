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

describe('join-subject — a slow auth check is a retry, not a sign-out', () => {
  test('the wait is twelve seconds, not six', () => {
    expect(ROUTE).toContain('const AUTH_WAIT_MS = 12_000;');
    expect(ROUTE).not.toContain('resolve(null), 6000)');
  });

  test('a timeout answers 503 with Retry-After, never 401', () => {
    const timeoutBranch = ROUTE.slice(ROUTE.indexOf('if (!auth) {'), ROUTE.indexOf('if (!auth.success)'));
    expect(timeoutBranch.length).toBeGreaterThan(0);
    expect(timeoutBranch).toContain('status: 503');
    expect(timeoutBranch).toContain("'Retry-After': '2'");
    expect(timeoutBranch).not.toContain('status: 401');
  });

  test('the client waits longer than the server, so it cannot abort first', () => {
    expect(UI).toContain("controller.abort(), 20000");
  });
});
