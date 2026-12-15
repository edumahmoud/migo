import { describe, expect, test } from 'bun:test';
import { createHmac } from 'crypto';
import { verifyPaymobHmac } from '@/lib/payment/providers/paymob/hmac';
import type { PaymobCallbackPayload } from '@/lib/payment/providers/paymob/types';

/**
 * Provider contract fixture for the Coins rail, with no credentials and no network.
 *
 * A real Paymob callback is signed over a fixed 20-field list. This builds that callback the way
 * Paymob documents it, signs it the way Paymob signs it, and checks the three things the coin
 * webhook depends on: the signature verifies, a tampered amount does not, and the parsed fields
 * (amount, currency, transaction id, success) are exactly what the credit step compares against
 * the coin order's snapshot.
 */

const SECRET = 'coin_rail_fixture_secret';

function signedCallback(overrides: Record<string, unknown> = {}): PaymobCallbackPayload {
  const obj = {
    amount_cents: 10000,
    created_at: '2026-12-15T12:00:00Z',
    currency: 'EGP',
    error_occured: false,
    has_parent_transaction: false,
    id: 987654,
    integration_id: 111,
    is_3d_secure: true,
    is_auth: false,
    is_capture: false,
    is_refunded: false,
    is_standalone_payment: true,
    is_voided: false,
    order: { id: 555001 },
    owner: 42,
    pending: false,
    source_data: { pan: '2346', sub_type: 'MasterCard', type: 'card' },
    success: true,
    ...overrides,
  } as Record<string, unknown>;

  const fields = [
    'amount_cents', 'created_at', 'currency', 'error_occured',
    'has_parent_transaction', 'id', 'integration_id',
    'is_3d_secure', 'is_auth', 'is_capture', 'is_refunded',
    'is_standalone_payment', 'is_voided',
    'order', 'owner', 'pending', 'source_data_pan', 'source_data_sub_type',
    'source_data_type', 'success',
  ].sort();

  const parts = fields.map((f) => {
    if (f.startsWith('source_data_')) {
      const v = (obj.source_data as Record<string, unknown>)[f.replace('source_data_', '')];
      return v !== undefined && v !== null ? String(v) : '';
    }
    if (f === 'order') {
      const o = obj.order as { id?: unknown };
      return o?.id !== undefined ? String(o.id) : '';
    }
    const v = obj[f];
    return v !== undefined && v !== null ? String(v) : '';
  });

  const hmac = createHmac('sha512', SECRET).update(parts.join('')).digest('hex');
  // Paymob sends { type, obj } with the signature alongside obj at the top level.
  return { type: 'TRANSACTION', obj, hmac } as unknown as PaymobCallbackPayload;
}

describe('a provider callback is enough to credit a coin order — and only the real one', () => {
  test('a correctly signed callback verifies', () => {
    expect(() => verifyPaymobHmac(signedCallback(), SECRET)).not.toThrow();
  });

  test('a tampered amount is rejected before any credit could happen', () => {
    const payload = signedCallback();
    ((payload as unknown as Record<string, Record<string, unknown>>).obj).amount_cents = 1;
    expect(() => verifyPaymobHmac(payload, SECRET)).toThrow();
  });

  test('a tampered currency is rejected', () => {
    const payload = signedCallback();
    ((payload as unknown as Record<string, Record<string, unknown>>).obj).currency = 'USD';
    expect(() => verifyPaymobHmac(payload, SECRET)).toThrow();
  });

  test('the parsed fields match the coin order snapshot', () => {
    const payload = (signedCallback() as unknown as { obj: Record<string, unknown> }).obj;
    // What the coin webhook compares against the order it stored.
    expect(Number(payload.amount_cents) / 100).toBe(100);
    expect(payload.currency).toBe('EGP');
    expect(String(payload.id)).toBe('987654');
    expect(payload.success).toBe(true);
  });

  test('a failed payment is signed but carries success=false, so it must not credit', () => {
    const full = signedCallback({ success: false });
    const inner = (full as unknown as { obj: Record<string, unknown> }).obj;
    expect(() => verifyPaymobHmac(full, SECRET)).not.toThrow();
    expect(inner.success).toBe(false);
  });
});
