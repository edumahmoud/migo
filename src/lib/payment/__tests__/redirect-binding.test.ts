// =====================================================
// Redirect → order binding (v255)
// =====================================================
// A valid gateway signature proves the redirect came from the gateway. It
// does NOT prove the redirect belongs to the order the client asked us to
// verify. Replaying a signed redirect from a successful payment against a
// different pending order of the same student activated that order for free
// on 2026-12-08 (order 36076064, 350 EGP, كيمياء).
//
// These tests pin the binding rules the route relies on.
// =====================================================

import { describe, test, expect } from 'bun:test';
import {
  checkRedirectBinding,
  expectedBindingFor,
  isCompositeRefGuardError,
  isDuplicatePaymentRefError,
  paymentRefForOrder,
  COMPOSITE_REF_GUARD_CODE,
} from '../redirect-binding';

describe('checkRedirectBinding — a signed redirect must belong to the order it activates', () => {
  test('same order ref + same amount → bound', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '672922165',
      signedAmountCents: 35000,
      expectedOrderRefs: ['672922165'],
      expectedAmountCents: 35000,
    })).toEqual({ ok: true });
  });

  test('replayed redirect from another order (ref mismatch) → refused', () => {
    // The real incident: the 500 EGP payment's redirect replayed on the 350 order.
    expect(checkRedirectBinding({
      signedOrderRef: '672925234',
      signedAmountCents: 50000,
      expectedOrderRefs: ['672922165'],
      expectedAmountCents: 35000,
    })).toEqual({ ok: false, reason: 'order_ref_mismatch' });
  });

  test('same ref but a different amount → refused', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '672922165',
      signedAmountCents: 50000,
      expectedOrderRefs: ['672922165'],
      expectedAmountCents: 35000,
    })).toEqual({ ok: false, reason: 'amount_mismatch' });
  });

  test('redirect with no order ref → refused (cannot be bound)', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '',
      signedAmountCents: 35000,
      expectedOrderRefs: ['672922165'],
      expectedAmountCents: 35000,
    })).toEqual({ ok: false, reason: 'order_ref_missing' });
  });

  test('redirect with no amount → refused', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '672922165',
      signedAmountCents: 0,
      expectedOrderRefs: ['672922165'],
      expectedAmountCents: 35000,
    })).toEqual({ ok: false, reason: 'amount_missing' });
  });

  test('order with no provider ref at all → refused', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '672922165',
      signedAmountCents: 35000,
      expectedOrderRefs: [''],
      expectedAmountCents: 35000,
    })).toEqual({ ok: false, reason: 'order_ref_mismatch' });
  });

  test('multi-subject session: sibling ref + session total → bound (legit cart still works)', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '672900001',
      signedAmountCents: 85000,
      expectedOrderRefs: ['672900002', '672900001'],
      expectedAmountCents: 85000,
    })).toEqual({ ok: true });
  });

  test('replayed redirect on a session order with the wrong amount → refused', () => {
    expect(checkRedirectBinding({
      signedOrderRef: '672900001',
      signedAmountCents: 50000,
      expectedOrderRefs: ['672900002', '672900001'],
      expectedAmountCents: 85000,
    })).toEqual({ ok: false, reason: 'amount_mismatch' });
  });
});

describe('isCompositeRefGuardError — guard refusals are never retried as enrollment', () => {
  test('detects the payments guard code in a Postgres error message', () => {
    expect(isCompositeRefGuardError({
      message: `new row violates: ${COMPOSITE_REF_GUARD_CODE}: order 36076064 is not in a checkout session`,
    })).toBe(true);
  });

  test('unrelated errors are not guard refusals', () => {
    expect(isCompositeRefGuardError({ message: 'amount_mismatch' })).toBe(false);
    expect(isCompositeRefGuardError(null)).toBe(false);
    expect(isCompositeRefGuardError(undefined)).toBe(false);
  });
});

describe('expectedBindingFor — what a signed redirect must match', () => {
  const order = { provider_order_ref: '672922165', grand_total: 350, amount: 350 };

  test('standalone order: its own ref and its own total', () => {
    expect(expectedBindingFor(order)).toEqual({ orderRefs: ['672922165'], amountCents: 35000 });
  });

  test('order without grand_total falls back to amount', () => {
    expect(expectedBindingFor({ provider_order_ref: 'r1', grand_total: null, amount: 300 }))
      .toEqual({ orderRefs: ['r1'], amountCents: 30000 });
  });

  test('checkout session: sibling refs and the session total are allowed', () => {
    const sibling = { provider_order_ref: null, grand_total: 500, amount: 500 };
    expect(expectedBindingFor(order, [order, sibling]))
      .toEqual({ orderRefs: ['672922165', '672922165', ''], amountCents: 85000 });
  });
});

describe('paymentRefForOrder — the reference written for a paid order', () => {
  test('standalone order records the gateway transaction id on its own', () => {
    expect(paymentRefForOrder('590725063', '36076064', null)).toBe('590725063');
    expect(paymentRefForOrder('590725063', '36076064', undefined)).toBe('590725063');
  });

  test('order inside a checkout session records the composite form', () => {
    expect(paymentRefForOrder('590725063', '36076064', 'sess-1'))
      .toBe('590725063:36076064');
  });

  test('the composite form is never produced without a session', () => {
    expect(paymentRefForOrder('590725063', '36076064', null)).not.toContain(':');
  });
});

describe('isDuplicatePaymentRefError — a reused transaction is a replay', () => {
  test('unique violation by SQLSTATE', () => {
    expect(isDuplicatePaymentRefError({ code: '23505', message: 'whatever' })).toBe(true);
  });

  test('unique violation reported only in the message', () => {
    expect(isDuplicatePaymentRefError({
      message: 'duplicate key value violates unique constraint "payments_provider_payment_id_key"',
    })).toBe(true);
  });

  test('other failures are not treated as a replay', () => {
    expect(isDuplicatePaymentRefError({ message: 'amount_mismatch' })).toBe(false);
    expect(isDuplicatePaymentRefError(null)).toBe(false);
  });
});
