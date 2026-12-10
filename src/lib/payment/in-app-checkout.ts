/**
 * In-app checkout (embedded Paymob Pixel) — feature flag + payload builder.
 *
 * What it is: instead of sending the student to Paymob's hosted page, the
 * payment form is rendered inside our own page (which the Android app already
 * shows in its WebView), so the student never leaves the app.
 *
 * Safety rules baked in here:
 *   - On by default, and `INAPP_CHECKOUT_ENABLED=0` turns it off. The switch
 *     still exists so it can be killed without a code change, but nothing has
 *     to be set for the sheet to show.
 *   - The browser only ever receives the PUBLIC key (Paymob's own design) plus
 *     the per-order `client_secret`. The secret key never leaves the server.
 *   - Payment status is still decided by the HMAC-verified webhook. Nothing in
 *     this file can mark an order paid.
 *   - Fawry has no embedded form — it stays on its reference-code path.
 */
import type { CreatePaymentResult } from '@/lib/payment/types';

export function isInAppCheckoutEnabled(): boolean {
  // On unless someone switches it off: the sheet is the product now, and a
  // missing env var must not hide it.
  const raw = (process.env.INAPP_CHECKOUT_ENABLED ?? '').trim().toLowerCase();
  return raw !== '0' && raw !== 'false' && raw !== 'off' && raw !== 'no';
}

/**
 * QA accounts allowed to use the embedded sheet while the flag stays off.
 *
 * The address sits on a reserved test domain that registration refuses
 * (`.test` is on the signup blocklist), so no real student can ever match it.
 * This exists so the sheet can be exercised end to end in production without
 * turning the flag on for every student.
 */
export const IN_APP_QA_EMAIL_SUFFIX = '@attendo-qa.test';

export function isInAppCheckoutQaAccount(email?: string | null): boolean {
  const value = (email ?? '').trim().toLowerCase();
  return value.length > IN_APP_QA_EMAIL_SUFFIX.length && value.endsWith(IN_APP_QA_EMAIL_SUFFIX);
}

export interface InAppCheckout {
  /** Per-order secret from the Intention API (expires in an hour). */
  client_secret: string;
  /** Paymob public key — safe in the browser by design. */
  public_key: string;
  /** QA preview: the browser may render this sheet even when the web build flag is off. */
  qa?: boolean;
}

/**
 * Build the payload the browser needs to render Pixel, or null when in-app
 * checkout must not be offered for this attempt.
 */
export function buildInAppCheckout(input: {
  enabled: boolean;
  provider: 'paymob' | 'fawry' | string;
  /** The method the student picked. Pixel renders cards only. */
  paymentMethod?: 'card' | 'wallet' | 'fawry';
  clientSecret?: string | null;
  publicKey?: string | null;
  /** QA preview only — see `isInAppCheckoutQaAccount`. */
  qa?: boolean;
}): InAppCheckout | null {
  if (!input.enabled) return null;
  if (input.provider !== 'paymob') return null;
  // Wallet has its own approval flow (the student approves in the wallet app),
  // and Fawry hands out a reference code — neither has an embedded card form.
  if ((input.paymentMethod ?? 'card') !== 'card') return null;
  const clientSecret = (input.clientSecret ?? '').trim();
  const publicKey = (input.publicKey ?? '').trim();
  if (!clientSecret || !publicKey) return null;
  return {
    client_secret: clientSecret,
    public_key: publicKey,
    ...(input.qa ? { qa: true } : {}),
  };
}

// ─── Iframe-hosted gateways (Kashier) ────────────────────────────────────────
//
// A gateway without an in-page SDK can still be embedded: its own hosted
// checkout page goes in an iframe, and the page talks to us with postMessage.
// The student stays inside the app; the card fields never touch our DOM, so the
// PCI scope does not change.
//
// The session URL is the one Kashier documents:
//   https://payments.kashier.io/session/<sessionId>?mode=test|live

export interface IframeCheckout {
  /** Which gateway is inside the iframe — the sheet names it, and only this
   *  origin is allowed to post messages to us. */
  provider: string;
  session_id: string;
  session_url: string;
  qa?: boolean;
}

/** The only origin allowed to drive the embedded checkout. */
export const KASHIER_CHECKOUT_ORIGIN = 'https://payments.kashier.io';

/** The iframe URL for a Kashier session, in the environment that created it. */
export function kashierSessionUrl(sessionId: string, mode?: 'test' | 'live'): string {
  const id = encodeURIComponent(sessionId);
  return `${KASHIER_CHECKOUT_ORIGIN}/session/${id}?mode=${mode === 'test' ? 'test' : 'live'}`;
}

/**
 * Read the session id (and mode) back out of a Kashier session URL.
 *
 * The pay route reuses a fresh attempt instead of opening a second gateway
 * session. That reuse must land back in the embedded sheet, so it needs the
 * session id the URL already carries:
 *   https://payments.kashier.io/session/<sessionId>?mode=test|live
 */
export function parseKashierSessionUrl(url: string | null | undefined): { sessionId: string; mode: 'test' | 'live' } | null {
  const value = (url ?? '').trim();
  if (!value) return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.origin !== KASHIER_CHECKOUT_ORIGIN) return null;
  const match = parsed.pathname.match(/^\/session\/([^/]+)\/?$/);
  if (!match) return null;
  const sessionId = decodeURIComponent(match[1]);
  if (!sessionId) return null;
  const mode = parsed.searchParams.get('mode') === 'test' ? 'test' : 'live';
  return { sessionId, mode };
}

/**
 * Build the payload for an iframe-hosted checkout, or null when this attempt
 * cannot be embedded (wrong method, switched off, no session to show).
 */
export function buildIframeCheckout(input: {
  enabled: boolean;
  provider: string;
  paymentMethod?: 'card' | 'wallet' | 'fawry' | string;
  sessionId?: string | null;
  mode?: 'test' | 'live';
  qa?: boolean;
}): IframeCheckout | null {
  if (!input.enabled) return null;
  if ((input.provider ?? '').trim().toLowerCase() !== 'kashier') return null;
  if ((input.paymentMethod ?? 'card') !== 'card') return null;
  const sessionId = (input.sessionId ?? '').trim();
  if (!sessionId) return null;
  return {
    provider: 'kashier',
    session_id: sessionId,
    session_url: kashierSessionUrl(sessionId, input.mode),
    ...(input.qa ? { qa: true } : {}),
  };
}

/** Public key out of an adapter result's metadata, if the adapter put it there. */
export function publicKeyFromResult(result: CreatePaymentResult | null | undefined): string | null {
  const meta = result?.metadata;
  if (!meta || typeof meta !== 'object') return null;
  const value = (meta as Record<string, unknown>).publicKey;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// ─── The SDK we ship ─────────────────────────────────────────────────────────
//
// Paymob's docs point at `cdn.jsdelivr.net/npm/paymob-pixel@latest`. A floating
// version from a third-party CDN is the one part of the payment sheet that can
// fail silently inside a WebView, so the bundle is vendored instead: pinned,
// same-origin, and loaded as a classic script.
//
// Note: the docs also list `styles.css` / `main.css` next to the script, but
// those two files are not published in the package (both 404 on jsDelivr); the
// bundle carries its own CSS and injects it, so nothing else needs loading.

export const PIXEL_SDK_VERSION = '1.2.10';

/** Same-origin path of the vendored Pixel bundle. */
export function pixelScriptPath(version: string = PIXEL_SDK_VERSION): string {
  return `/vendor/paymob-pixel/${version}/main.js`;
}

/** Why the embedded form could not come up. Shown to the student as a code. */
export type PixelLoadFailure =
  | 'script_error'
  | 'script_timeout'
  | 'no_global'
  | 'container_missing'
  | 'init_failed';

const PIXEL_FAILURE_CODES: Record<PixelLoadFailure, string> = {
  script_error: 'PX-1',   // the bundle itself did not load (blocked / offline)
  script_timeout: 'PX-2', // no load and no error — a stalled connection
  no_global: 'PX-3',      // loaded, but the SDK never defined itself
  container_missing: 'PX-4',
  init_failed: 'PX-5',    // the SDK threw while drawing the form
};

export function pixelFailureCode(reason: string): string {
  return PIXEL_FAILURE_CODES[reason as PixelLoadFailure] ?? 'PX-0';
}

// ─── Mobile wallet ───────────────────────────────────────────────────────────

/**
 * The wallet number the student typed → the 11-digit local form Paymob expects
 * (`01` + operator digit + 8 digits), or null when it is not an Egyptian mobile
 * number. Accepts what people actually type: spaces, dashes, +20 / 0020 / 20
 * prefixes, and the number without the leading zero.
 */
export function normalizeWalletMsisdn(raw: string): string | null {
  const digits = (raw ?? '').replace(/\D/g, '');
  if (!digits) return null;
  let local = digits;
  if (local.startsWith('0020')) local = local.slice(4);
  else if (local.startsWith('20') && local.length >= 12) local = local.slice(2);
  if (local.length === 10 && local.startsWith('1')) local = `0${local}`;
  return /^01[0125]\d{8}$/.test(local) ? local : null;
}
