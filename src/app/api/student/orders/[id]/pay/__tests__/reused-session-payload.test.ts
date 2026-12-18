import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/student/orders/[id]/pay/route.ts', 'utf8');
const DIALOG = readFileSync('src/components/student/payment-summary-dialog.tsx', 'utf8');

describe('every press starts a fresh session', () => {
  test('the route never hands a stored session back', () => {
    // The old behaviour returned the stored checkout_url with reused: true.
    // That is what put a student on a page reading "Session expired, please
    // restart the checkout again" fifty-five minutes after the session began.
    expect(ROUTE).not.toContain("sessionAction === 'reuse'");
    expect(ROUTE).not.toContain('reused: true');
    expect(ROUTE).not.toContain('shouldReuseAttempt');
  });

  test('the only stored-session rule left is refusing an already-paid order', () => {
    expect(ROUTE).toContain("sessionAction === 'refuse-paid'");
    expect(ROUTE).toContain('decideSessionAction');
  });

  test('the dialog clears the stored session when the form is closed', () => {
    expect(DIALOG).toContain('/close-checkout');
    const close = DIALOG.indexOf('const handleOpenChange');
    const call = DIALOG.indexOf('/close-checkout', close);
    expect(call).toBeGreaterThan(close);
  });

  test('the dialog drops the previous surface before the next attempt', () => {
    const preparing = DIALOG.indexOf("setState('preparing');");
    const clearInApp = DIALOG.indexOf('setInAppCheckout(null);', preparing);
    const fetchPay = DIALOG.indexOf('const headers = await getCachedAuthHeaders();', preparing);
    expect(clearInApp).toBeGreaterThan(preparing);
    expect(fetchPay).toBeGreaterThan(clearInApp);
  });
});

describe('the form says when it is ready, not a stopwatch', () => {
  const SHEET = readFileSync('src/components/student/in-app-checkout-sheet.tsx', 'utf8');
const WATCHER = readFileSync('src/lib/payment/frame-readiness.ts', 'utf8');

  test('a drawn field or iframe moves the sheet to ready', () => {
    expect(SHEET).toContain('MutationObserver');
    expect(SHEET).toContain("querySelectorAll('input, iframe, select')");
  });

  test('nothing remounts the form on a timer', () => {
    // The old code remounted twice on a 6s check and then declared the load
    // failed, which killed a form that was still on its way (11 Dec).
    expect(SHEET).not.toContain('silentRemounts');
    expect(SHEET).not.toContain('FORM_RENDER_TIMEOUT_MS');
  });

  test('a form that never appears is reported, with a manual way out', () => {
    // The ceiling still exists and is still handed to the watcher; the reason now
    // comes from src/lib/payment/frame-readiness.ts, which owns the decision.
    expect(SHEET).toContain('FORM_RENDER_CEILING_MS');
    expect(SHEET).toContain('ceilingMs: FORM_RENDER_CEILING_MS');
    expect(SHEET).toContain('setFailure(reason)');
    expect(WATCHER).toContain("'form_not_rendered'");
    // The hosted page is offered by its own button, never taken automatically.
    expect(SHEET).not.toContain('hostedFallbackUsed');
  });
});
