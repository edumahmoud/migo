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
  /** Accent colour of the hosted checkout (hex or rgba). Defaults to the platform teal. */
  brandColor?: string;
  /** Background of the embedded checkout page. Defaults to white. */
  iframeBackgroundColor?: string;
  /** Which method the hosted page opens on. Defaults to card. */
  defaultMethod?: 'card' | 'wallet';
  /** Short lines shown on the hosted page above the form (key → text). */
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
 *
 * Documented answer (developers.kashier.io, "Get payment session"):
 *
 *   {
 *     "message": "success",
 *     "data": {
 *       "sessionId": "507f1f77bcf86cd799439012",
 *       "status": "PENDING",
 *       "merchantOrderId": "testOrder123",
 *       "amount": "100.00",
 *       "currency": "EGP",
 *       "method": "card",
 *       "orderId": "NA",
 *       …
 *     }
 *   }
 *
 * Two things about it are load-bearing:
 *  - the session document sits under `data`, not at the top level;
 *  - `data.amount` is a decimal string in major units, and `data.orderId` is the
 *    gateway's own order id — the string "NA" while the session has no payment.
 *    "NA" is not an id and must never be stored as one.
 */
export interface KashierSessionPaymentData {
  sessionId?: string;
  status?: 'SUCCESS' | 'FAILURE' | 'PENDING' | (string & {});
  createdAt?: string;
  updatedAt?: string;
  merchantId?: string;
  merchantOrderId?: string;
  /** Decimal string in major units ("100.00"). */
  amount?: number | string;
  currency?: string;
  method?: string;
  /** The gateway's own order id, or the string "NA". */
  orderId?: string;
  paymentChannel?: string;
  rfsDate?: string;
  lastTransactionType?: string;
  issuerAuthorizationCode?: string;
  metaData?: Record<string, unknown>;
  customer?: { email?: string; reference?: string; [key: string]: unknown };
  history?: Array<{ status?: string; date?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface KashierSessionPaymentResponse {
  message?: string;
  data?: KashierSessionPaymentData;
  [key: string]: unknown;
}

/**
 * GET /v3/payment/orders?search=<merchantOrderId> — Kashier's own record for an
 * order we created, with every transaction attempted against it.
 *
 * `status: 'CAPTURED'` is Kashier's paid state. A declined attempt is still a
 * stored transaction inside an HTTP 200, so the order-level status decides.
 */
export interface KashierOrderTransaction {
  transactionId?: string;
  operation?: string;
  status?: 'SUCCESS' | 'FAILURE' | 'PENDING' | (string & {});
  transactionResponseCode?: string;
  transactionResponseMessage?: unknown;
  isSettled?: boolean;
  amount?: number | string;
  currency?: string;
  [key: string]: unknown;
}

export type KashierOrderStatus =
  | 'INITIATED'
  | 'CAPTURED'
  | 'AUTHORIZED'
  | 'FAILED'
  | 'CANCELLED'
  | 'REVERSED'
  | 'EXPIRED'
  | 'REJECTED';

export interface KashierSearchedOrder {
  merchantOrderId?: string;
  orderId?: string;
  status?: KashierOrderStatus | (string & {});
  amount?: number | string;
  currency?: string;
  transactions?: KashierOrderTransaction[];
  [key: string]: unknown;
}

export interface KashierOrderSearchResponse {
  status?: string;
  message?: string;
  data?: KashierSearchedOrder[];
  pagination?: { total?: number; page?: number; limit?: number; pages?: number };
  [key: string]: unknown;
}
