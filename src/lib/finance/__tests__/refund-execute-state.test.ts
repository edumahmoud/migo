import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isAmbiguousGatewayFailure } from '@/lib/finance/refund-request-execute';

describe('refund execute state machine', () => {
  test('a gateway success that failed to book is an unknown outcome, not a refusal', () => {
    // refund-service refunded at the provider and then could not finalise: it
    // returns 500 with the refund_id it created.
    expect(isAmbiguousGatewayFailure({ status: 500, body: { success: false, error: 'x', refund_id: 'r-1' } })).toBe(true);
  });

  test('a plain refusal is not ambiguous', () => {
    expect(isAmbiguousGatewayFailure({ status: 400, body: { success: false, error: 'no gateway transaction' } })).toBe(false);
    expect(isAmbiguousGatewayFailure({ status: 500, body: { success: false, error: 'boom' } })).toBe(false);
  });

  test('a success is never classified as ambiguous', () => {
    expect(isAmbiguousGatewayFailure({ status: 200, body: { success: true, refund_id: 'r-1' } })).toBe(false);
  });

  const src = readFileSync('src/lib/finance/refund-request-execute.ts', 'utf8');

  test('the claim writes a stable idempotency key and counts the attempt', () => {
    expect(src).toContain('refundreq:${row.id}');
    expect(src).toContain('idempotency_key: idempotencyKey');
    expect(src).toContain('execution_attempts: attempt');
  });

  test('an ambiguous failure records unknown, never failed', () => {
    expect(src).toContain("execution_status: ambiguous ? 'unknown' : 'failed'");
  });

  test('the request keeps the provider refund id', () => {
    expect(src).toContain('provider_refund_id: providerRefundId');
    expect(src).toContain("from('refunds')");
  });
});
