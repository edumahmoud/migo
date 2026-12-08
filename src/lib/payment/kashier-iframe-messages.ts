/**
 * The postMessage contract of Kashier's iframe-hosted checkout.
 *
 * Kept apart from the component so the parsing can be tested without a DOM.
 * Only messages from the gateway's own origin are considered at all: any page
 * in the tab can post to us, and `paymentSuccess` is forgeable, so the caller
 * must still confirm the session on the server before showing a paid state.
 */

import { KASHIER_CHECKOUT_ORIGIN } from './in-app-checkout';

export type KashierMessageAction =
  | { kind: 'ready' }
  | { kind: 'paid' }
  | { kind: 'redirect'; url: string }
  | { kind: 'closed' }
  | { kind: 'ignored' };

export function readKashierMessage(origin: string, data: unknown): KashierMessageAction {
  if (origin !== KASHIER_CHECKOUT_ORIGIN) return { kind: 'ignored' };
  const payload = data as { message?: unknown; params?: { redirectUrl?: unknown } } | null;
  switch (payload?.message) {
    case 'contentLoaded':
      return { kind: 'ready' };
    case 'paymentSuccess':
      return { kind: 'paid' };
    case 'urlRedirection': {
      const url = payload?.params?.redirectUrl;
      return typeof url === 'string' && url ? { kind: 'redirect', url } : { kind: 'ignored' };
    }
    case 'closeIframe':
      return { kind: 'closed' };
    default:
      return { kind: 'ignored' };
  }
}
