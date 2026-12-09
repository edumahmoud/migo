import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/cron/reconcile-pending-orders/route.ts', 'utf8');
const ADAPTER = readFileSync('src/lib/payment/providers/kashier/adapter.ts', 'utf8');
const CLIENT = readFileSync('src/lib/payment/providers/kashier/client.ts', 'utf8');

describe('reconcile-pending-orders is provider-aware (v257, v259)', () => {
  test('it resolves the gateway provider instead of trusting the reference shape', () => {
    expect(ROUTE).toContain('isGatewayReferenceFor(');
    expect(ROUTE).toContain('payment_gateways');
  });

  test('it asks the order its own gateway, never one gateway for another', () => {
    expect(ROUTE).toContain('gatewayForOrder(');
    expect(ROUTE).toContain('listProviderTransactions(');
    // v259: the paymob-only filter is gone — Kashier is reconciled too
    expect(ROUTE).not.toContain("provider !== 'paymob'");
  });

  test('kashier answers the same question from its own record', () => {
    expect(ADAPTER).toContain('async listTransactions(');
    expect(ADAPTER).toContain('searchOrdersByMerchantOrder(');
    expect(CLIENT).toContain('/v3/payment/orders?');
    expect(CLIENT).toContain('search');
  });

  test('only an order-level CAPTURED counts as paid', () => {
    expect(ADAPTER).toContain("orderStatus === 'CAPTURED'");
    expect(ADAPTER).toContain('operation === \'pay\'');
  });
});
