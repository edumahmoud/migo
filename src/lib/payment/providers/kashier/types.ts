/**
 * Kashier — provider types.
 *
 * Written from developers.kashier.io: payment sessions at
 * /v3/payment/sessions (test host test-api.kashier.io, live api.kashier.io),
 * raw secret key in Authorization plus an api-key header, and an
 * x-kashier-signature webhook header. Not yet exercised against a live account.
 */

export interface KashierCredentials {
  /** Secret key — sent raw in the Authorization header (no "Bearer"). */
  secretKey: string;
  /** Payment API Key — the api-key header and the webhook signing key. */
  apiKey: string;
  /** Merchant ID (MID) shown in the Kashier dashboard. */
  merchantId: string;
}

export interface KashierConfiguration {
  /** 'test' uses test-api.kashier.io, anything else uses api.kashier.io. */
  mode?: 'test' | 'live';
  merchantRedirect: string;
  serverWebhook?: string;
  /**
   * The gateway's DB id, injected by PaymentService at call time. Used to pin
   * the webhook to the exact gateway config that created the session.
   */
  gatewayId?: string;
  /** Checkout page language. */
  display?: 'en' | 'ar';
  /** Comma-separated methods: card,wallet. */
  allowedMethods?: string;
}

export interface KashierSessionResponse {
  _id?: string;
  sessionUrl?: string;
  paymentParams?: { hash?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface KashierWebhookData {
  merchantOrderId?: string;
  kashierOrderId?: string;
  orderReference?: string;
  transactionId?: string;
  status?: 'SUCCESS' | 'FAILURE' | 'PENDING';
  method?: string;
  amount?: number;
  currency?: string;
  signatureKeys?: string[];
  card?: { cardInfo?: { maskedCard?: string; cardBrand?: string } };
  [key: string]: unknown;
}

export interface KashierWebhookPayload {
  event?: string;
  data?: KashierWebhookData;
}

/**
 * GET /v3/payment/sessions/{sessionId}/payment — Kashier's own record of the
 * session's payment. This is the read-back the adapter used to say did not
 * exist, so an order no longer depends on the webhook arriving.
 */
export interface KashierSessionPayment {
  _id?: string;
  status?: 'SUCCESS' | 'FAILURE' | 'PENDING' | (string & {});
  transactionId?: string;
  amount?: number | string;
  currency?: string;
  order?: string;
  merchantOrderId?: string;
  [key: string]: unknown;
}
