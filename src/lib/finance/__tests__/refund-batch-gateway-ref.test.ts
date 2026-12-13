import { describe, expect, test } from 'bun:test';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';

/**
 * The batch refund used to decide "electronic or manual" with the Paymob-only parser, which
 * matches digits alone. A Kashier reference (TX-…) therefore read as no transaction at all and
 * the dialog offered manual recording for an order that was paid by card.
 */
const gatewayRef = (ref: string | null) => gatewayTransactionRefFromReference(null, ref);

describe('a gateway reference decides electronic vs manual, for every gateway', () => {
  test('a Kashier transaction id is a real gateway reference', () => {
    expect(gatewayRef('TX-5565791866')).toBe('TX-5565791866');
  });

  test('a Paymob numeric id still works', () => {
    expect(gatewayRef('512345678')).toBe('512345678');
  });

  test('the trailing order uuid is stripped from either kind', () => {
    expect(gatewayRef('TX-5565791866:4a3258d5-7064-4068-88ac-3e66d9582530')).toBe('TX-5565791866');
    expect(gatewayRef('512345678:4a3258d5-7064-4068-88ac-3e66d9582530')).toBe('512345678');
  });

  test('our own markers are not gateway transactions', () => {
    for (const ref of ['manual_cash', 'free_plan', 'force_activate', 'order_123', 'verify_x']) {
      expect(gatewayRef(ref)).toBeNull();
    }
  });

  test('an empty reference is manual', () => {
    expect(gatewayRef(null)).toBeNull();
    expect(gatewayRef('')).toBeNull();
  });
});
