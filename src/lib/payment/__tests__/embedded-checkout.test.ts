import { describe, expect, it } from 'bun:test';
import { resolveEmbeddedCheckout } from '../embedded-checkout';

describe('resolveEmbeddedCheckout', () => {
  it('offers the embedded form for Paymob card when the gate is open', () => {
    const r = resolveEmbeddedCheckout({ provider: 'paymob', paymentMethod: 'card', enabled: true });
    expect(r.requiresHostedRedirect).toBe(false);
    expect(r.reason).toBeUndefined();
    expect(r.capability).toEqual({ gateway: 'native-fields', app: 'native-fields', effective: 'native-fields' });
  });

  it('still records what the gateway can do when our gate is closed', () => {
    const r = resolveEmbeddedCheckout({ provider: 'paymob', paymentMethod: 'card', enabled: false });
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('embedded-checkout-disabled');
    // The gateway is capable; we simply are not offering it on this attempt.
    expect(r.capability.gateway).toBe('native-fields');
    expect(r.capability.effective).toBe('redirect-only');
  });

  it('sends a wallet payment to the hosted flow, because wallets approve in their own app', () => {
    const r = resolveEmbeddedCheckout({ provider: 'paymob', paymentMethod: 'wallet', enabled: true });
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('method-has-no-embedded-form');
  });

  it('says a Kashier iframe is a gateway capability we have not built, not a missing feature', () => {
    const r = resolveEmbeddedCheckout({ provider: 'kashier', paymentMethod: 'card', enabled: true });
    expect(r.capability.gateway).toBe('iframe-hosted');
    expect(r.capability.app).toBe('redirect-only');
    expect(r.capability.effective).toBe('redirect-only');
    expect(r.requiresHostedRedirect).toBe(true);
    expect(r.reason).toBe('embedded-checkout-not-built-yet');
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
    const r = resolveEmbeddedCheckout({ provider: '  PayMob ', paymentMethod: 'card', enabled: true });
    expect(r.requiresHostedRedirect).toBe(false);
  });
});
