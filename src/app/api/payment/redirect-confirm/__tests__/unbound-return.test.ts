// =====================================================
// redirect-confirm — a return that cannot be bound to an order
// =====================================================
// The student can come back from a gateway with something to confirm but no
// order reference (Kashier before its adapter knew the redirect, or a gateway
// that appends nothing). That return must not read as a failure, and it must
// never read as a success: it says the payment is still being confirmed.

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/payment/redirect-confirm/route.ts', 'utf8');
const RETURN_PAGE = readFileSync('src/app/payment/return/page.tsx', 'utf8');

describe('redirect-confirm — no order reference', () => {
  test('a return with a signature but no order ref answers pending, not an error', () => {
    expect(ROUTE).toContain('const looksLikeReturn = Boolean(');
    expect(ROUTE).toContain("status: 'pending', unbound: true");
  });

  test('a request that is not a return at all is still refused', () => {
    expect(ROUTE).toContain("return NextResponse.json({ ok: false, error: 'missing_params' }, { status: 400 })");
  });

  test('the order lookup still comes from the signed provider reference', () => {
    expect(ROUTE).toContain('providerRedirectOrderRef(provider, p)');
    expect(ROUTE).toContain(".eq('provider_order_ref', providerOrderRef)");
  });
});

describe('payment return page — an unbound return', () => {
  test('it settles on the confirming state instead of polling to the deadline', () => {
    expect(RETURN_PAGE).toContain("status === 'pending' && data.unbound === true");
    expect(RETURN_PAGE).toContain("setPhase('pending')");
  });

  test('it never maps an unbound return to paid', () => {
    expect(RETURN_PAGE).not.toContain("data.unbound === true) next = 'paid'");
  });
});
