import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/student/orders/[id]/pay/route.ts', 'utf8');
const DIALOG = readFileSync('src/components/student/payment-summary-dialog.tsx', 'utf8');

describe('a resumed session returns the payload its surface needs', () => {
  test('the embedded payload is rebuilt from the stored checkout URL', () => {
    expect(ROUTE).toContain('paymobEmbeddedFromCheckoutUrl');
    expect(ROUTE).toContain("parsed.searchParams.get('publicKey')");
    expect(ROUTE).toContain("parsed.searchParams.get('clientSecret')");
    expect(ROUTE).toContain('in_app: reusedInApp');
  });

  test('a resumed session with no embedded form is marked hosted', () => {
    expect(ROUTE).toContain('checkout_mode: embedded ? \'embedded\' : \'hosted\'');
    expect(ROUTE).toContain("hosted_redirect: embedded ? null : { reason: 'session-reused' }");
  });

  test('the dialog drops the previous surface before the next attempt', () => {
    const preparing = DIALOG.indexOf("setState('preparing');");
    const clearInApp = DIALOG.indexOf('setInAppCheckout(null);', preparing);
    const fetchPay = DIALOG.indexOf('const headers = await getCachedAuthHeaders();', preparing);
    expect(clearInApp).toBeGreaterThan(preparing);
    expect(fetchPay).toBeGreaterThan(clearInApp);
  });
});
