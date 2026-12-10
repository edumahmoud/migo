import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const DIALOG = readFileSync('src/components/student/payment-summary-dialog.tsx', 'utf8');
const SHEET = readFileSync('src/components/student/hosted-checkout-sheet.tsx', 'utf8');

describe('the web gets the gateway page inside our sheet', () => {
  test('the SDK form stays the primary path, the hosted page only replaces it on failure', () => {
    // The embedded form is what real devices use; it is never skipped on web.
    expect(DIALOG).not.toContain('!isNativeApp()');
    expect(DIALOG).toContain('setHostedSheet({ url, orderId');
    expect(DIALOG).toContain('<HostedCheckoutSheet');
  });

  test('a drawn form is never reported as a failed load', () => {
    const SHEET = readFileSync('src/components/student/in-app-checkout-sheet.tsx', 'utf8');
    expect(SHEET).toContain("querySelectorAll('input, iframe, select').length");
    expect(SHEET).toContain('if (drawn > 0) {');
  });

  test('the sheet only shows paid after the server confirms', () => {
    expect(SHEET).toContain("fetch('/api/student/orders/verify-after-redirect'");
    expect(SHEET).toContain('paid.current = true');
    expect(SHEET).not.toContain('paymentSuccess');
  });

  test('a frame that returns to our own origin counts as the return, not as payment', () => {
    expect(SHEET).toContain('href.startsWith(window.location.origin)');
    expect(SHEET).toContain('void confirm()');
  });
});

describe('the sheet lets the student pick the method the server charges', () => {
  const SHEET = readFileSync('src/components/student/in-app-checkout-sheet.tsx', 'utf8');

  test('the picker exists and switches the method the pay call carries', () => {
    expect(SHEET).toContain('setMethod(option)');
    expect(SHEET).toContain("paymentSummary.inApp.walletTab");
    expect(SHEET).toContain("initiatePayment(orderId, await getCachedAuthHeaders(), 'wallet'");
  });
});

describe('a sheet outside the dialog content opts back into pointer events', () => {
  for (const file of ['kashier-checkout-sheet.tsx', 'hosted-checkout-sheet.tsx']) {
    test(`${file} is interactive inside a modal dialog`, () => {
      const src = readFileSync(`src/components/student/${file}`, 'utf8');
      // Radix's modal dialog sets pointer-events: none on the body while it is
      // open; a sheet rendered outside DialogContent inherits it and takes no
      // taps at all unless it opts back in.
      expect(src).toContain("pointerEvents: 'auto'");
      expect(src).toContain("touchAction: 'manipulation'");
    });
  }
});
