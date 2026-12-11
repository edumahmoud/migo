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
  test('an order whose reference was cleared is still reconciled from its attempt history', () => {
    expect(ROUTE).toContain('order_payment_attempts');
    expect(ROUTE).toContain('orphanRefs');
    expect(ROUTE).toContain("eq('status', 'pending')");
  });

  test('one run at a time, a bounded batch, and a heartbeat that can go stale', () => {
    // v268: a row claim with an expiry, not a session-scoped advisory lock
    expect(ROUTE).toContain('locked_until');
    expect(ROUTE).toContain('LOCK_TTL_MS');
    expect(ROUTE).not.toContain('pg_try_advisory_lock');
    expect(ROUTE).toContain('unlock matched no row');
    expect(ROUTE).toContain('BATCH_LIMIT');
    expect(ROUTE).toContain('TIME_BUDGET_MS');
    expect(ROUTE).toContain('cron_heartbeats');
    expect(ROUTE).toContain('STALE_HEARTBEAT_MS');
  });
});
