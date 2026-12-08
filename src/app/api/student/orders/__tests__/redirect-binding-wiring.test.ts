// =====================================================
// verify-after-redirect — replay-guard wiring (v255)
// =====================================================
// The decision logic lives in src/lib/payment/redirect-binding.ts and is
// unit-tested there. This file pins the wiring: the route must actually call
// those checks at BOTH activation sites, and must not fall back to
// "activate anyway" or to direct enrollment when the database refuses.
//
// (A behavioural test of the route handler is not possible in this suite:
// bun's mock.module is process-wide, and other route tests register a partial
// mock of '@/lib/auth-helpers' that is applied first, so a second route test
// cannot boot the handler.)
// =====================================================

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = 'src/app/api/student/orders/verify-after-redirect/route.ts';
const src = readFileSync(ROUTE, 'utf8');

const count = (needle: string): number => src.split(needle).length - 1;

describe('verify-after-redirect — a signed redirect is bound before it activates', () => {
  test('both activation sites check the redirect binding', () => {
    // Strategy 0 fallback + Strategy 2 (time-based) both call it.
    expect(count('checkRedirectBinding(')).toBeGreaterThanOrEqual(2);
    expect(count('expectedRedirectBinding(')).toBeGreaterThanOrEqual(2);
  });

  test('an amount mismatch is never waved through', () => {
    expect(src).not.toContain('Activate anyway');
    expect(src).not.toContain('trying anyway');
    expect(count('AMOUNT_MISMATCH')).toBeGreaterThanOrEqual(1);
  });

  test('a transaction that belongs to another order is refused', () => {
    expect(src).toContain('TXN_ORDER_MISMATCH');
    expect(src).toContain('merchantOrderId');
  });

  test('a payments-guard refusal never falls through to direct enrollment', () => {
    expect(count('isCompositeRefGuardError(')).toBeGreaterThanOrEqual(2);
  });
});

describe('payment reference format — composite only inside a checkout session (v255)', () => {
  const CRON = 'src/app/api/cron/reconcile-pending-orders/route.ts';
  const cronSrc = readFileSync(CRON, 'utf8');

  test('no activation site builds `<txn>:<orderId>` by hand any more', () => {
    expect(src).not.toContain('`${basePaymobTxId}:');
    expect(cronSrc).not.toContain('`${successfulTx.id}:');
  });

  test('both route sites go through paymentRefForOrder', () => {
    expect(count('paymentRefForOrder(')).toBeGreaterThanOrEqual(2);
    expect(cronSrc).toContain('paymentRefForOrder(');
  });

  test('a duplicate payment reference never falls through to direct enrollment', () => {
    expect(count('isDuplicatePaymentRefError(')).toBeGreaterThanOrEqual(2);
  });
});

describe('verify-after-redirect — an already-paid order is reported as success', () => {
  // The gateway webhook often lands before the browser returns. The order is
  // then already `paid`, the old flow found nothing to confirm and answered
  // "تعذر تأكيد حالة الدفع" on a completed payment (Kashier, 2026-12-08).
  test('the route answers success when the order is already settled', () => {
    expect(src).toContain("strategy: 'already_paid'");
    expect(src).toContain('already_settled: true');
    expect(src).toContain(".eq('status', 'paid')");
  });

  test('the student-facing messages name no single gateway', () => {
    expect(src).not.toContain('تأكيد Paymob');
    expect(src).not.toContain('الدفع على Paymob');
  });
});
