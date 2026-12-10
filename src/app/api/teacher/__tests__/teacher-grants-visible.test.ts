import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/teacher/orders/route.ts', 'utf8');
const SECTION = readFileSync('src/components/teacher/teacher-pending-orders-section.tsx', 'utf8');

describe('a teacher sees the grants they sent, with their status', () => {
  test('the orders route also returns the teacher_add seats', () => {
    expect(ROUTE).toContain("eq('enrollment_method', 'teacher_add')");
    expect(ROUTE).toContain('grants,');
  });

  test('the section renders the status and the date of each grant', () => {
    expect(SECTION).toContain('pendingOrders.grantsTitle');
    expect(SECTION).toContain('pendingOrders.grantStatusPending');
    expect(SECTION).toContain('pendingOrders.grantStatusApproved');
    expect(SECTION).toContain('pendingOrders.grantStatusRejected');
    expect(SECTION).toContain('pendingOrders.grantDate');
  });

  test('the pending counter counts orders and pending grants together', () => {
    expect(SECTION).toContain("const pendingTotal = orders.length + grants.filter((g) => g.status === 'pending').length;");
    expect(SECTION).toContain("t('pendingOrders.pendingCount', { count: pendingTotal })");
  });
});
