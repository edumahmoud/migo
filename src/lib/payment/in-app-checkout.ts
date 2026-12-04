/**
 * In-app checkout (embedded Paymob Pixel) — feature flag + payload builder.
 *
 * What it is: instead of sending the student to Paymob's hosted page, the
 * payment form is rendered inside our own page (which the Android app already
 * shows in its WebView), so the student never leaves the app.
 *
 * Safety rules baked in here:
 *   - Off unless `INAPP_CHECKOUT_ENABLED=1`. A flag flip is the only way to
 *     turn it on, and it can be turned off without a deploy-time migration.
 *   - The browser only ever receives the PUBLIC key (Paymob's own design) plus
 *     the per-order `client_secret`. The secret key never leaves the server.
 *   - Payment status is still decided by the HMAC-verified webhook. Nothing in
 *     this file can mark an order paid.
 *   - Fawry has no embedded form — it stays on its reference-code path.
 */
import type { CreatePaymentResult } from '@/lib/payment/types';

export function isInAppCheckoutEnabled(): boolean {
  const raw = (process.env.INAPP_CHECKOUT_ENABLED ?? '').trim().toLowerCase();
  return raw === '1' || raw === 'true';
}

export interface InAppCheckout {
  /** Per-order secret from the Intention API (expires in an hour). */
  client_secret: string;
  /** Paymob public key — safe in the browser by design. */
  public_key: string;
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
}): InAppCheckout | null {
  if (!input.enabled) return null;
  if (input.provider !== 'paymob') return null;
  // Wallet has its own approval flow (the student approves in the wallet app),
  // and Fawry hands out a reference code — neither has an embedded card form.
  if ((input.paymentMethod ?? 'card') !== 'card') return null;
  const clientSecret = (input.clientSecret ?? '').trim();
  const publicKey = (input.publicKey ?? '').trim();
  if (!clientSecret || !publicKey) return null;
  return { client_secret: clientSecret, public_key: publicKey };
}

/** Public key out of an adapter result's metadata, if the adapter put it there. */
export function publicKeyFromResult(result: CreatePaymentResult | null | undefined): string | null {
  const meta = result?.metadata;
  if (!meta || typeof meta !== 'object') return null;
  const value = (meta as Record<string, unknown>).publicKey;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}
