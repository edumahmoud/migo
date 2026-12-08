import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/join-subject/route.ts', 'utf8');
const UI = readFileSync('src/components/shared/subjects-section.tsx', 'utf8');

describe('join-subject — paid courses go through the order + payment path (v256)', () => {
  test('the route decides through decideJoinByCode', () => {
    expect(ROUTE).toContain('decideJoinByCode(');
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
