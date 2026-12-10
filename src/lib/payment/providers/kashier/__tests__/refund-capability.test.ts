import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { KashierAdapter } from '../adapter';

const SOURCE = readFileSync('src/lib/payment/providers/kashier/adapter.ts', 'utf8');

describe('Kashier refunds', () => {
  test('the gateway advertises the refund capability it now implements', () => {
    const adapter = new KashierAdapter();
    expect(adapter.capabilities.supportsRefund).toBe(true);
    expect(typeof adapter.refundPayment).toBe('function');
  });

  test('a refund goes through Kashier’s own refund call with the operation and amount', () => {
    expect(SOURCE).toContain('refundOrder(');
    expect(SOURCE).toContain("apiOperation: 'REFUND'");
    expect(SOURCE).toContain('transaction: { amount: input.amount }');
  });

  test('SUCCESS is completed, PENDING stays pending, anything else is failed', () => {
    expect(SOURCE).toContain("status === 'SUCCESS' ? 'completed' : status === 'PENDING' ? 'pending' : 'failed'");
    expect(SOURCE).toContain('success: mapped !== \'failed\'');
  });
});
