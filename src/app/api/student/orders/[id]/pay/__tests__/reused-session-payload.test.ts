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

describe('an embedded form that draws nothing is a failure, not a ready sheet', () => {
  const SHEET = readFileSync('src/components/student/in-app-checkout-sheet.tsx', 'utf8');

  test('an empty container flips the sheet to failed so the way out shows', () => {
    expect(SHEET).toContain('FORM_RENDER_TIMEOUT_MS');
    expect(SHEET).toContain("querySelectorAll('input, iframe, select')");
    expect(SHEET).toContain("setFailure('form_not_rendered')");
  });
});
