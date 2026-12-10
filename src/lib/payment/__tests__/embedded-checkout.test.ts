import { describe, expect, it } from 'bun:test';
import { resolveEmbeddedCheckout } from '../embedded-checkout';

describe('resolveEmbeddedCheckout', () => {
  it('sends Paymob to its hosted page: this build does not embed it', () => {
    // The Pixel's intention request is cross-origin and Paymob answered it
    // without a CORS header in the browser, so the embedded form never drew.
    const r = resolveEmbeddedCheckout({ provider: 'paymob', paymentMethod: 'card', enabled: true });
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('embedded-checkout-not-built-yet');
    expect(r.capability).toEqual({ gateway: 'native-fields', app: 'redirect-only', effective: 'redirect-only' });
  });

  it('still records what the gateway can do when our gate is closed', () => {
    const r = resolveEmbeddedCheckout({ provider: 'kashier', paymentMethod: 'card', enabled: false });
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('embedded-checkout-disabled');
    // The gateway is capable; we simply are not offering it on this attempt.
    expect(r.capability.gateway).toBe('iframe-hosted');
    expect(r.capability.effective).toBe('redirect-only');
  });

  it('sends a wallet payment to the hosted flow, because wallets approve in their own app', () => {
    const r = resolveEmbeddedCheckout({ provider: 'kashier', paymentMethod: 'wallet', enabled: true });
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('method-has-no-embedded-form');
  });

  it('renders a Kashier iframe now that this build hosts one', () => {
    const r = resolveEmbeddedCheckout({ provider: 'kashier', paymentMethod: 'card', enabled: true });
    expect(r.capability.gateway).toBe('iframe-hosted');
    expect(r.capability.app).toBe('iframe-hosted');
    expect(r.capability.effective).toBe('iframe-hosted');
    expect(r.requiresHostedRedirect).toBe(false);
  });

  it('treats a gateway with no embedded option as such', () => {
    const r = resolveEmbeddedCheckout({ provider: 'fawry', paymentMethod: 'card', enabled: true });
    expect(r.capability.gateway).toBe('redirect-only');
    expect(r.reason).toBe('gateway-has-no-embedded-checkout');
  });

  it('falls back to redirect-only for an unknown gateway rather than assuming', () => {
    const r = resolveEmbeddedCheckout({ provider: 'mystery-pay', enabled: true });
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('gateway-has-no-embedded-checkout');
  });

  it('matches the provider regardless of case or padding', () => {
    const r = resolveEmbeddedCheckout({ provider: '  Kashier ', paymentMethod: 'card', enabled: true });
    expect(r.requiresHostedRedirect).toBe(false);
  });
});
