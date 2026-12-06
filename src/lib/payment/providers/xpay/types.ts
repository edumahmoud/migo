/**
 * XPay — provider types.
 *
 * Written from XPay's public API reference (docs.xpay.app): hosted checkout
 * sessions at https://api.xpay.app, bearer secret key, HMAC-SHA256 webhook
 * signatures. Not yet exercised against a live XPay account.
 */

export interface XPayCredentials {
  /** sk_test_… / sk_live_… — sent as "Authorization: Bearer <key>". */
  secretKey: string;
  /** whsec_… of the webhook endpoint; signs every delivered event. */
  webhookSecret: string;
}

export interface XPayConfiguration {
  /** Where the customer lands after paying. */
  redirectUrl: string;
  /** Our public webhook URL (kept for reference; XPay endpoints are registered in its dashboard). */
  webhookUrl?: string;
  /** Checkout page language: ar / en / auto. */
  locale?: 'ar' | 'en' | 'auto';
  /** Restrict the session to these methods (each must be enabled on the account). */
  paymentMethodTypes?: Array<'card' | 'fawry' | 'valu' | 'apple_pay'>;
}

export interface XPayCheckoutSession {
  id: string;
  object?: string;
  status?: 'open' | 'complete' | 'expired';
  paymentStatus?: 'paid' | 'unpaid' | 'no_payment_required';
  amount?: number;
  currency?: string;
  url?: string | null;
  clientSecret?: string | null;
  paymentIntentId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface XPayRefund {
  id: string;
  object?: string;
  status?: string;
  amount?: number;
  currency?: string;
  paymentIntentId?: string | null;
  chargeId?: string | null;
}
