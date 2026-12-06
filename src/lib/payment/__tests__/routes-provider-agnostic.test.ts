// =====================================================
// Payment routes stay provider-agnostic
// =====================================================
// The point of the refactor: no payment route or finance service imports a
// provider's client or signature helper, and none decides behaviour by
// comparing a provider name. A new gateway is one adapter file plus its schema.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '../../../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

const paymentSurfaces = [
  'src/app/api/student/orders/[id]/pay/route.ts',
  'src/app/api/payment/redirect-confirm/route.ts',
  'src/app/api/payment/available-methods/route.ts',
  'src/app/api/student/orders/verify-after-redirect/route.ts',
  'src/app/api/cron/reconcile-pending-orders/route.ts',
  'src/lib/finance/refund-service.ts',
  'src/lib/email/receipts.ts',
];

describe('no provider client or signature helper is imported by the routes', () => {
  for (const path of paymentSurfaces) {
    test(path, () => {
      const src = read(path);
      expect(src).not.toContain('providers/paymob/client');
      expect(src).not.toContain('providers/paymob/hmac');
      expect(src).not.toContain('PaymobTransactionResponse');
    });
  }
});

describe('provider choice and provider data come from the gateway row', () => {
  test('the pay route labels the response with the provider that served it', () => {
    const src = read('src/app/api/student/orders/[id]/pay/route.ts');
    expect(src).toContain('servedProvider');
    expect(src).not.toContain("provider: requestedPaymentMethod === 'fawry' ? 'fawry' : 'paymob'");
  });

  test('redirect-confirm asks the bridge which provider signed the redirect', () => {
    const src = read('src/app/api/payment/redirect-confirm/route.ts');
    expect(src).toContain('verifyProviderRedirect');
    expect(src).toContain('providerRedirectOrderRef');
  });

  test('available methods come from each adapter, not a provider name', () => {
    const src = read('src/app/api/payment/available-methods/route.ts');
    expect(src).toContain('listProviderMethods');
    expect(src).not.toContain("g.provider === 'paymob'");
    expect(src).not.toContain("g.provider === 'fawry'");
  });

  test('the refund path is gated by the adapter capability, not by being Paymob', () => {
    const src = read('src/lib/finance/refund-service.ts');
    expect(src).toContain('capabilities.supportsRefund');
    expect(src).toContain('inspectProviderPayment');
    expect(src).not.toContain("gatewayAdapter.gateway.provider !== 'paymob'");
  });

  test('the cron reconciler asks the order gateway for its transactions', () => {
    const src = read('src/app/api/cron/reconcile-pending-orders/route.ts');
    expect(src).toContain('listProviderTransactions');
    expect(src).toContain('gatewayForOrder');
  });

  test('the post-redirect verification asks the order gateway', () => {
    const src = read('src/app/api/student/orders/verify-after-redirect/route.ts');
    expect(src).toContain('listProviderTransactions');
    expect(src).toContain('verifyProviderRedirect');
    expect(src).not.toContain('let authToken');
  });
});
