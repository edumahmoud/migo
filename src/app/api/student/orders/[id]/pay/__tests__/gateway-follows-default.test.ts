import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/student/orders/[id]/pay/route.ts', 'utf8');

describe('a pending order follows the default gateway', () => {
  test('the snapshot on the order is re-read against the current default', () => {
    expect(ROUTE).toContain("from('payment_gateways')");
    expect(ROUTE).toContain("eq('is_default', true)");
    expect(ROUTE).toContain("eq('is_enabled', true)");
    expect(ROUTE).toContain('gatewayId = defaultGatewayId');
  });

  test('a fee snapshot pinned to one gateway keeps the order on it', () => {
    const guard = ROUTE.indexOf("not('gateway_provider', 'is', null)");
    const swap = ROUTE.indexOf('gatewayId = defaultGatewayId');
    expect(guard).toBeGreaterThan(-1);
    expect(swap).toBeGreaterThan(guard);
    expect(ROUTE).toContain('length === 0');
  });

  test('fawry keeps its own gateway lookup', () => {
    expect(ROUTE).toContain("eq('provider', 'fawry')");
    expect(ROUTE).toContain("requestedPaymentMethod !== 'fawry'");
  });
});
