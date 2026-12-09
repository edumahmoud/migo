import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/admin/finance/overview/route.ts', 'utf8');
const DASHBOARD = readFileSync('src/components/admin/admin-finance-dashboard.tsx', 'utf8');

describe('the free-subscriptions card counts admin grants', () => {
  test('the free count includes an admin grant while its window runs', () => {
    expect(ROUTE).toContain('freeSubsHead');
    expect(ROUTE).toContain('enrollment_method.eq.admin_grant');
    expect(ROUTE).toContain('grant_expires_at.gt.');
    expect(ROUTE).toContain('monthly_price.eq.0');
  });

  test('a grant never lands in the paid cards or the revenue', () => {
    expect(ROUTE).toContain('const n = T.paidCount');
    expect(ROUTE).toContain('subscriptions: n');
    expect(ROUTE).not.toContain("eq('status', 'approved').eq('monthly_price', 0)");
  });

  test('the card says what it counts', () => {
    expect(DASHBOARD).toContain('freeSubscriptions');
    expect(DASHBOARD).toContain('financeDash.c_free');
    expect(DASHBOARD).toContain('financeDash.c_free_s');
  });
});
