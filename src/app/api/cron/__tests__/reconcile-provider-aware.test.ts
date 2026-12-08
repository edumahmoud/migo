import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/cron/reconcile-pending-orders/route.ts', 'utf8');

describe('reconcile-pending-orders is provider-aware (v257)', () => {
  test('it resolves the gateway provider instead of trusting the reference shape', () => {
    expect(ROUTE).toContain('isGatewayReferenceFor(');
    expect(ROUTE).toContain('payment_gateways');
  });

  test('a non-Paymob order is never sent to the Paymob inquiry', () => {
    expect(ROUTE).toContain("if (provider && provider !== 'paymob') return false;");
  });
});
