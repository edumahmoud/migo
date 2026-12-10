import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const DIALOG = readFileSync('src/components/student/payment-summary-dialog.tsx', 'utf8');
const SHEET = readFileSync('src/components/student/hosted-checkout-sheet.tsx', 'utf8');

describe('the web gets the gateway page inside our sheet', () => {
  test('a web answer with a checkout url opens the hosted sheet, the app keeps the SDK form', () => {
    expect(DIALOG).toContain('!isMultiMode && !isNativeApp()');
    expect(DIALOG).toContain('setHostedSheet({ url: result.checkoutUrl');
    expect(DIALOG).toContain('<HostedCheckoutSheet');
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
