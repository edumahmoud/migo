import { describe, expect, test } from 'bun:test';
import { paymobTransactionIdFromReference } from '../utils';

describe('paymobTransactionIdFromReference', () => {
  test('bare numeric id', () => {
    expect(paymobTransactionIdFromReference('587497310')).toBe('587497310');
  });
  test('"<txId>:<orderUuid>" (webhook, redirect, cron, multi-order checkout)', () => {
    expect(paymobTransactionIdFromReference('587497310:faa3ed74-72f2-4a2d-961f-989485f66c43')).toBe('587497310');
  });
  test('two orders of one checkout resolve to the same Paymob transaction', () => {
    const a = paymobTransactionIdFromReference('587497310:d963d824-5f09-4267-8ce6-67e12cf76332');
    const b = paymobTransactionIdFromReference('587497310:faa3ed74-72f2-4a2d-961f-989485f66c43');
    expect(a).toBe(b);
  });
  test.each(['manual_1c9b6e0e-0000-4000-8000-000000000000', 'force_abc', 'gateway_abc', 'verify_abc', 'timefallback_abc', 'manual_agent_x'])(
    'manual or fallback id %s is not a gateway transaction',
    (ref) => {
      expect(paymobTransactionIdFromReference(ref)).toBeNull();
    },
  );
  test('empty, null, junk or zero', () => {
    for (const ref of [null, undefined, '', '  ', '0', '12ab', ':abc', '123:', '123:not uuid!']) {
      expect(paymobTransactionIdFromReference(ref as string | null | undefined)).toBeNull();
    }
  });
});
