import { describe, expect, it } from 'bun:test';
import { KASHIER_CHECKOUT_ORIGIN } from '../in-app-checkout';
import { readKashierMessage } from '../kashier-iframe-messages';

describe('Kashier iframe messages', () => {
  it('ignores anything not sent by the gateway origin', () => {
    expect(readKashierMessage('https://evil.example', { message: 'paymentSuccess' })).toEqual({ kind: 'ignored' });
    expect(readKashierMessage('https://payments.kashier.io.evil.example', { message: 'paymentSuccess' })).toEqual({ kind: 'ignored' });
    expect(readKashierMessage('http://payments.kashier.io', { message: 'paymentSuccess' })).toEqual({ kind: 'ignored' });
  });

  it('drops the spinner when the checkout finishes loading', () => {
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'contentLoaded' })).toEqual({ kind: 'ready' });
  });

  it('reports a payment claim without treating it as proof', () => {
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'paymentSuccess' })).toEqual({ kind: 'paid' });
  });

  it('follows a redirect the checkout asks for', () => {
    expect(
      readKashierMessage(KASHIER_CHECKOUT_ORIGIN, {
        message: 'urlRedirection',
        params: { redirectUrl: 'https://acs.bank.example/3ds', redirectMethod: 'get' },
      }),
    ).toEqual({ kind: 'redirect', url: 'https://acs.bank.example/3ds' });
  });

  it('ignores a redirect with no destination', () => {
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'urlRedirection', params: {} })).toEqual({ kind: 'ignored' });
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'urlRedirection' })).toEqual({ kind: 'ignored' });
  });

  it('closes when the checkout says so', () => {
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'closeIframe' })).toEqual({ kind: 'closed' });
  });

  it('ignores unknown and malformed payloads', () => {
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'success' })).toEqual({ kind: 'paid' });
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'failure' })).toEqual({ kind: 'failed' });
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, { message: 'merchantStoreRedirect', params: { redirectUrl: 'https://lms-attendo.vercel.app/pay/return' } }))
      .toEqual({ kind: 'redirect', url: 'https://lms-attendo.vercel.app/pay/return' });
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, null)).toEqual({ kind: 'ignored' });
    expect(readKashierMessage(KASHIER_CHECKOUT_ORIGIN, 'paymentSuccess')).toEqual({ kind: 'ignored' });
  });
});
