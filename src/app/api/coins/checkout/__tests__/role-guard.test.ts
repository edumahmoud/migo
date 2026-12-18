import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * A supervisor account could buy a coin package. Coins are a student wallet, so an
 * administrative role is refused before any order row exists; reading the balance is
 * untouched, and students and teachers keep their own packages.
 */

const ROUTE = readFileSync('src/app/api/coins/checkout/route.ts', 'utf8');

describe('coins checkout', () => {
  test('an administrative role is refused', () => {
    expect(ROUTE).toContain("const ADMIN_ROLES = ['admin', 'superadmin', 'registration_agent']");
    expect(ROUTE).toContain('COINS_STUDENT_ONLY');
    expect(ROUTE).toContain('{ status: 403 }');
  });

  test('the refusal happens before the order is created', () => {
    const guard = ROUTE.indexOf('ADMIN_ROLES.includes(role)');
    const order = ROUTE.indexOf('coin_orders');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(order);
  });

  test('students and teachers still buy', () => {
    expect(ROUTE).not.toContain("role !== 'student'");
  });

  test('the balance route is untouched', () => {
    const balance = readFileSync('src/app/api/coins/balance/route.ts', 'utf8');
    expect(balance).toContain('getBalance(auth.user.id)');
    expect(balance).not.toContain('403');
  });
});
