/**
 * Embedded-checkout capability, per gateway.
 *
 * The in-app sheet is not a Paymob feature — it is a capability some gateways
 * have and others do not, at different levels. This module is the single place
 * that answers "what can this gateway do here?", so the pay route and the sheet
 * never have to guess and never fall back silently.
 *
 * The three levels, from best to worst:
 *
 *   native-fields  The gateway's SDK draws its own card fields inside our page
 *                  and hands back a validity signal. Nothing we render touches
 *                  card data. Paymob's Pixel is this level.
 *
 *   iframe-hosted  The gateway renders its whole hosted checkout page inside an
 *                  iframe on our page, and talks to us with postMessage.
 *                  Kashier documents this: `sessionUrl` as the iframe src, and
 *                  the checkout posts `contentLoaded` / `paymentSuccess` /
 *                  `urlRedirection` / `closeIframe` back to us. Rendered by
 *                  `kashier-checkout-sheet.tsx`; a `paymentSuccess` message is
 *                  never trusted on its own — the server confirms it first.
 *
 *   redirect-only  No embedded option at all: the student goes to the gateway's
 *                  hosted page. Fawry's reference-code flow is this level.
 *
 * The rule this module exists to enforce: when the effective level is
 * redirect-only, the UI must SAY SO before navigating. No silent redirect.
 */

export type EmbeddedCheckoutMode = 'native-fields' | 'iframe-hosted' | 'redirect-only';

/** Why the student is being sent to the gateway's page instead of paying here. */
export type HostedRedirectReason =
  | 'gateway-has-no-embedded-checkout'
  | 'embedded-checkout-not-built-yet'
  | 'embedded-checkout-disabled'
  | 'method-has-no-embedded-form'
  /** The gateway said it could embed but never handed us the keys to do it. */
  | 'gateway-returned-no-client-secret';

export interface EmbeddedCheckoutCapability {
  /** What the gateway documents it can do. */
  gateway: EmbeddedCheckoutMode;
  /** What this build actually renders today. */
  app: EmbeddedCheckoutMode;
  /** What this attempt will really get. */
  effective: EmbeddedCheckoutMode;
}

export interface EmbeddedCheckoutResolution {
  capability: EmbeddedCheckoutCapability;
  /** True when the student must be sent to the gateway's own page. */
  requiresHostedRedirect: boolean;
  /** Set whenever `requiresHostedRedirect` is true — the UI must show it. */
  reason?: HostedRedirectReason;
}

/**
 * Gateway capabilities as documented by the gateways themselves.
 *
 * Adding a gateway here is a promise about what its docs say, and the `app`
 * column is a promise about what we shipped. Keep them apart: claiming a
 * capability we did not build would either break the sheet or, worse, look like
 * an embedded form that silently redirects.
 */
const GATEWAY_CAPABILITY: Record<string, EmbeddedCheckoutMode> = {
  paymob: 'native-fields',
  kashier: 'iframe-hosted',
};

/**
 * What this build can render, per gateway.
 *
 * Paymob is redirect-only here on purpose. Its Pixel draws the card form only
 * after its own XHR to `/v1/intention/element/<pk>/<csk>/` succeeds, and that
 * XHR is a cross-origin request that depends on Paymob answering with a CORS
 * header. Measured 2026-12-10: the same URL answered 200 with
 * `access-control-allow-origin` for our origin from a server, and the browser
 * blocked the identical request for a missing header, so the form drew nothing
 * and the student saw a failed load. Paymob now pays on its own hosted page,
 * which needs no CORS at all. Kashier keeps its iframe.
 */
const APP_CAPABILITY: Record<string, EmbeddedCheckoutMode> = {
  paymob: 'redirect-only',
  kashier: 'iframe-hosted',
};

/**
 * Whether this build renders an embedded form for a gateway. The pay route asks
 * this before it hands the browser anything to mount, so a gateway we do not
 * embed never reaches the sheet.
 */
export function canEmbedProvider(provider: string | null | undefined): boolean {
  const key = (provider ?? '').trim().toLowerCase();
  return (APP_CAPABILITY[key] ?? 'redirect-only') !== 'redirect-only';
}

function modeRank(mode: EmbeddedCheckoutMode): number {
  return mode === 'native-fields' ? 2 : mode === 'iframe-hosted' ? 1 : 0;
}

function weakest(a: EmbeddedCheckoutMode, b: EmbeddedCheckoutMode): EmbeddedCheckoutMode {
  return modeRank(a) <= modeRank(b) ? a : b;
}

/** Methods that have an embedded form at all. Wallets approve in their own app. */
function methodSupportsEmbedded(paymentMethod?: string): boolean {
  return (paymentMethod ?? 'card') === 'card';
}

export function resolveEmbeddedCheckout(input: {
  provider: string;
  paymentMethod?: string;
  /** The feature flag / QA gate that governs the in-app sheet. */
  enabled: boolean;
}): EmbeddedCheckoutResolution {
  const provider = (input.provider ?? '').trim().toLowerCase();
  const gateway = GATEWAY_CAPABILITY[provider] ?? 'redirect-only';
  const app = APP_CAPABILITY[provider] ?? 'redirect-only';
  const effective = weakest(gateway, app);

  if (effective === 'redirect-only') {
    return {
      capability: { gateway, app, effective },
      requiresHostedRedirect: true,
      reason: gateway === 'redirect-only' ? 'gateway-has-no-embedded-checkout' : 'embedded-checkout-not-built-yet',
    };
  }
  if (!methodSupportsEmbedded(input.paymentMethod)) {
    return {
      capability: { gateway, app, effective: 'redirect-only' },
      requiresHostedRedirect: true,
      reason: 'method-has-no-embedded-form',
    };
  }
  if (!input.enabled) {
    return {
      capability: { gateway, app, effective: 'redirect-only' },
      requiresHostedRedirect: true,
      reason: 'embedded-checkout-disabled',
    };
  }
  return { capability: { gateway, app, effective }, requiresHostedRedirect: false };
}
