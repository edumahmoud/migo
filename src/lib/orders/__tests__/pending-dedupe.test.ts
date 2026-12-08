import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isDuplicatePendingOrderError, PENDING_ORDER_UNIQUE_INDEX } from '../pending-dedupe';

describe('isDuplicatePendingOrderError — a second pending order is not an error, it is the existing one', () => {
  test('recognises the unique index refusal', () => {
    expect(isDuplicatePendingOrderError({
      code: '23505',
      message: `duplicate key value violates unique constraint "${PENDING_ORDER_UNIQUE_INDEX}"`,
    })).toBe(true);
  });

  test('ignores unrelated unique violations and failures', () => {
    expect(isDuplicatePendingOrderError({ code: '23505', message: 'duplicate key value violates unique constraint "orders_provider_order_ref_key"' })).toBe(false);
    expect(isDuplicatePendingOrderError({ message: 'permission denied' })).toBe(false);
    expect(isDuplicatePendingOrderError(null)).toBe(false);
  });

  test('the route reuses the existing order instead of failing', () => {
    const route = readFileSync('src/app/api/student/orders/route.ts', 'utf8');
    expect(route).toContain('isDuplicatePendingOrderError(');
    // two insert sites: the first attempt and the retry without plan columns
    expect(route.split("isDuplicatePendingOrderError(").length - 1).toBeGreaterThanOrEqual(2);
  });

  test('the migration only constrains pending orders', () => {
    const sql = readFileSync('supabase/migrations/v256_orders_one_pending_per_subject.sql', 'utf8');
    expect(sql).toContain('CREATE UNIQUE INDEX IF NOT EXISTS orders_one_pending_per_subject');
    expect(sql).toContain("WHERE status = 'pending'");
  });
});
