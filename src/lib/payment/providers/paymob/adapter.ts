/**
 * Paymob Adapter — Accept API
 *
 * Implements the PaymentGateway interface for Paymob's Accept API.
 *
 * ROOT CAUSE of previous failure: the adapter used the Intention API
 * (`intake.paymob.com`) which does NOT resolve in DNS (NXDOMAIN).
 * Switched to the Accept API (`accept.paymob.com`) which is the
 * only working Paymob API.
 *
 * Accept API flow (3 steps + redirect):
 *   1. POST /api/auth/tokens           → auth token
 *   2. POST /api/ecommerce/orders      → Paymob order ID
 *   3. POST /api/acceptance/payment_keys → payment token
 *   4. Redirect to /api/acceptance/iframes/{id}?payment_token={token}
 *
 * Webhook callback: SAME format as before — HMAC verification is
 * unchanged. The only difference: the Accept API callback uses
 * `obj.order.merchant_order_id` (our UUID) instead of
 * `obj.special_reference`. The adapter now checks both.
 *
 * BILLING DATA:
 *   Paymob's Accept API requires all billing_data fields to be
 *   present (non-empty). The student doesn't fill these in — we
 *   provide safe defaults:
 *     - first_name/last_name: from customerName (or 'Student'/'User')
 *     - email: from customerEmail (or 'student@attendo.local')
 *     - phone_number: from customerPhone, normalized to E.164 (+20...)
 *     - building/floor/apartment/street/shipping_method: 'NA'
 *     - city: 'Cairo', country: 'EG'
 *
 *   The phone number normalization handles the common Egyptian formats:
 *     - '01012345678'           → '+201012345678'
 *     - '201012345678'          → '+201012345678'
 *     - '+201012345678'         → '+201012345678'
 *     - '0020101234567'         → '+20101234567'
 *   If the phone can't be parsed, falls back to a valid Egyptian
 *   test number ('+201000000000').
 */

import { paymentMethodFromSourceData } from '@/lib/payment/payment-method';
import {
  PaymentCreationFailedError,
  PaymentVerificationFailedError,
  WebhookVerificationFailedError,
  GatewayConfigurationInvalidError,
} from '../../errors';
import {
  getAuthToken,
  createOrder,
  getPaymentKey,
  buildIframeUrl,
  createIntention,
  buildUnifiedCheckoutUrl,
  getTransaction,
  getOrderTransactions,
  inspectTransaction,
  probeIntentionAuth,
  refundTransaction,
  payWithWallet,
} from './client';
import { verifyPaymobHmac, verifyRedirectHmacFromUrlParams } from './hmac';
import { buildAttemptReference, stripAttemptSuffix } from './reference';
import { appendGatewayIdToUrl, paymobTransactionIdFromReference } from '../../utils';
import type {
  PaymentGateway,
  GatewayCapabilities,
  GatewayCredentials,
  GatewayConfiguration,
  CreatePaymentInput,
  CreatePaymentResult,
  VerifyPaymentInput,
  VerifyPaymentResult,
  WebhookInput,
  WebhookResult,
  GatewayConnectionTestResult,
  PaymentStatus,
  RefundInput,
  RefundResult,
  PaymentMethodId,
  ProviderTransaction,
  RedirectVerificationResult,
  ProviderPaymentFacts,
  StoredPaymentMethod,
  WalletPaymentInput,
  WalletPaymentResult,
} from '../../types';
import type { PaymobCredentials, PaymobConfiguration, PaymobCallbackPayload } from './types';

// ─── Paymob capabilities ───
const PAYMOB_CAPABILITIES: GatewayCapabilities = {
  supportsRefund: true,        // POST /api/acceptance/void_refund/refund
  supportsVerify: true,         // GET transaction endpoint
  supportsWebhook: true,        // HMAC-verified callbacks
  supportsTestConnection: true, // Validates by actually calling Paymob /api/auth/tokens
  supportsRedirectCheckout: true,  // Hosted iframe checkout
  supportsEmbeddedCheckout: false,
};

// ─── Amount conversion: major units → cents ───
function toCents(amount: number): number {
  return Math.round(amount * 100);
}

// ─── Normalize phone number to E.164 (Egyptian) ───
//
// Paymob's Accept API validates `billing_data.phone_number` strictly.
// Historically, plain Egyptian numbers like '01012345678' triggered
// HTTP 500 because Paymob expected the country-code prefix.
//
// This function accepts the common Egyptian formats and returns
// a string in E.164 form starting with '+20'. If the input can't
// be parsed, it falls back to a valid Egyptian test number.
//
function normalizeEgPhone(input: string | undefined | null): string {
  const fallback = '+201000000000';
  if (!input || typeof input !== 'string') return fallback;

  // Strip everything except digits and leading +
  let s = input.trim();

  // Already in E.164 form
  if (/^\+20\d{9,12}$/.test(s)) return s;

  // Remove spaces, dashes, parens
  s = s.replace(/[\s\-()]/g, '');

  // Strip leading '00' (international prefix)
  if (s.startsWith('00')) s = s.slice(2);

  // Now we should have either:
  //   '20xxxxxxxxxx' (already has country code)
  //   '0xxxxxxxxxx'  (Egyptian local — leading 0)
  //   'xxxxxxxxxxx'  (no leading 0)

  if (s.startsWith('20')) return `+${s}`;
  if (s.startsWith('0')) s = s.slice(1);
  // Egyptian mobile numbers: 10 digits (01x xxxxxxxx)
  // Egyptian landline: 9-10 digits without leading 0
  if (s.length >= 9 && s.length <= 12) {
    return `+20${s}`;
  }

  return fallback;
}

// ─── Cast credentials safely ───
function castCredentials(creds: GatewayCredentials): PaymobCredentials {
  const c = creds as unknown as PaymobCredentials;
  if (!c.secretKey || typeof c.secretKey !== 'string') {
    throw new GatewayConfigurationInvalidError('paymob', 'Missing or invalid API Key (secretKey)');
  }
  if (!c.hmacSecret || typeof c.hmacSecret !== 'string') {
    throw new GatewayConfigurationInvalidError('paymob', 'Missing or invalid hmacSecret');
  }
  if (!c.integrationIds || !Array.isArray(c.integrationIds) || c.integrationIds.length === 0) {
    throw new GatewayConfigurationInvalidError('paymob', 'Missing integrationIds — required for Accept API (found in Paymob Dashboard → Payment Channels → Integrations)');
  }
  return c;
}

// ─── Cast configuration safely ───
function castConfiguration(config?: GatewayConfiguration): PaymobConfiguration {
  if (!config) {
    throw new GatewayConfigurationInvalidError('paymob', 'Missing configuration (notificationUrl, redirectionUrl)');
  }
  const c = config as unknown as PaymobConfiguration;
  if (!c.notificationUrl || typeof c.notificationUrl !== 'string') {
    throw new GatewayConfigurationInvalidError('paymob', 'Missing notificationUrl');
  }
  if (!c.redirectionUrl || typeof c.redirectionUrl !== 'string') {
    throw new GatewayConfigurationInvalidError('paymob', 'Missing redirectionUrl');
  }
  return c;
}

// ─── The adapter ───
export class PaymobAdapter implements PaymentGateway {
  readonly provider = 'paymob';
  readonly capabilities = PAYMOB_CAPABILITIES;

  // ─── Provider hooks for the shared payment routes ───

  /** Cards always; the mobile wallet only when an integration id is saved. */
  listMethods(credentials: GatewayCredentials): PaymentMethodId[] {
    const creds = credentials as unknown as { walletIntegrationId?: number | string | null };
    const methods: PaymentMethodId[] = ['card'];
    if (Number(creds.walletIntegrationId) > 0) methods.push('wallet');
    return methods;
  }

  /** Paymob puts its order id in the redirect's `order` param. */
  extractRedirectOrderRef(params: Record<string, string>): string | null {
    const ref = (params.order ?? '').trim();
    return /^[0-9]+$/.test(ref) ? ref : null;
  }

  /**
   * The signed redirect back from Paymob. Same rule as before: the HMAC (same
   * secret as the webhook) is the only thing trusted; the unsigned params
   * (payment_callback, merchant_order_id) prove nothing.
   */
  async verifyRedirect(
    params: Record<string, string>,
    credentials: GatewayCredentials,
  ): Promise<RedirectVerificationResult> {
    const creds = credentials as unknown as { hmacSecret?: string };
    const empty: RedirectVerificationResult = {
      valid: false,
      successful: false,
      providerOrderRef: '',
      transactionRef: '',
      amountCents: 0,
    };
    if (!creds.hmacSecret || !params.hmac) return empty;
    if (!verifyRedirectHmacFromUrlParams(params, creds.hmacSecret)) return empty;

    const flag = (v?: string) => v === 'true' || v === '1';
    const successful = flag(params.success) && !flag(params.pending) && !flag(params.is_refunded)
      && !flag(params.is_voided) && !flag(params.error_occured);

    return {
      valid: true,
      successful,
      providerOrderRef: (params.order ?? '').trim(),
      transactionRef: (params.id ?? '').trim(),
      amountCents: Number(params.amount_cents),
      currency: params.currency || undefined,
    };
  }

  /** Paymob's transactions for one of its orders (needs the legacy API key). */
  async listTransactions(
    providerOrderRef: string,
    credentials: GatewayCredentials,
  ): Promise<ProviderTransaction[]> {
    const creds = credentials as unknown as { apiKey?: string };
    if (!creds.apiKey) return [];
    const token = await getAuthToken(creds.apiKey);
    const rows = await getOrderTransactions(token, providerOrderRef);
    return rows.map((t) => ({
      id: String(t.id),
      success: t.success === true,
      pending: t.pending === true,
      refunded: t.is_refunded === true,
      amountCents: Number(t.amount_cents ?? 0),
      currency: t.currency ?? undefined,
      merchantOrderId: t.order?.merchant_order_id ?? undefined,
      sourceData: (t as unknown as { source_data?: unknown }).source_data,
    }));
  }

  /** One transaction by its id (the redirect carries only the id). */
  async getTransaction(
    transactionRef: string,
    credentials: GatewayCredentials,
  ): Promise<ProviderTransaction | null> {
    const creds = credentials as unknown as { apiKey?: string };
    if (!creds.apiKey) return null;
    const token = await getAuthToken(creds.apiKey);
    const t = await getTransaction(token, transactionRef);
    if (!t) return null;
    return {
      id: String(t.id),
      success: t.success === true,
      pending: t.pending === true,
      refunded: t.is_refunded === true,
      amountCents: Number(t.amount_cents ?? 0),
      currency: t.currency ?? undefined,
      merchantOrderId: t.order?.merchant_order_id ?? undefined,
      sourceData: (t as unknown as { source_data?: unknown }).source_data,
    };
  }

  /** Paymob's own record for a transaction (used to confirm a refund). */
  async inspectPayment(
    transactionRef: string,
    credentials: GatewayCredentials,
  ): Promise<ProviderPaymentFacts> {
    const creds = credentials as unknown as { apiKey?: string };
    if (!creds.apiKey) return { checked: false, refundedCents: null, isRefunded: null };
    const token = await getAuthToken(creds.apiKey);
    const facts = await inspectTransaction(token, transactionRef);
    return {
      checked: true,
      refundedCents: facts.refundedAmountCents ?? 0,
      isRefunded: !!facts.isRefunded,
      paymentMethod: facts.paymentMethod,
    };
  }

  /** We store "<txId>" or "<txId>:<orderUuid>" in provider_payment_id. */
  parsePaymentReference(reference: string): string | null {
    return paymobTransactionIdFromReference(reference) ?? null;
  }

  paymentMethodFromData(data: unknown): StoredPaymentMethod | undefined {
    return paymentMethodFromSourceData(data);
  }

  /**
   * Mobile wallet from a number the student typed in our own sheet.
   *
   * Uses the wallet integration (`walletIntegrationId`) on the Accept API:
   * order → payment key → POST /api/acceptance/payments/pay with the number.
   * Paymob answers with the approval page; the student approves in the wallet
   * app and the webhook confirms. Nothing here marks anything paid.
   */
  async createWalletPayment(
    input: WalletPaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<WalletPaymentResult> {
    const creds = castCredentials(credentials);
    const config = castConfiguration(configuration);

    if (!creds.walletIntegrationId) {
      throw new GatewayConfigurationInvalidError(
        'paymob',
        'Wallet payment is not configured — set walletIntegrationId in gateway credentials',
      );
    }
    if (input.amount <= 0) {
      throw new PaymentCreationFailedError('paymob', 'Amount must be > 0');
    }

    const amountCents = toCents(input.amount);
    const notificationUrl = config.gatewayId
      ? appendGatewayIdToUrl(config.notificationUrl, config.gatewayId)
      : config.notificationUrl;

    const authToken = await getAuthToken(creds.apiKey ?? creds.secretKey);

    // A retry on the same order reuses the Paymob order the first attempt
    // created: Paymob answers a second order with the same merchant_order_id
    // with 422 "duplicate". The payment key is minted fresh either way.
    const existingOrderId = Number(input.existingProviderOrderId ?? '');
    const order = Number.isFinite(existingOrderId) && existingOrderId > 0
      ? { id: existingOrderId }
      : await createOrder(authToken, {
        amount_cents: amountCents,
        currency: input.currency,
        merchant_order_id: input.orderId,
        items: [
          { name: input.description || 'Course Subscription', amount_cents: amountCents, quantity: 1 },
        ],
      });

    const nameParts = (input.customerName ?? '').trim().split(/\s+/);
    const paymentKey = await getPaymentKey(authToken, {
      amount_cents: amountCents,
      order_id: order.id,
      currency: input.currency,
      integration_id: Number(creds.walletIntegrationId),
      billing_data: {
        first_name: nameParts[0] || 'Student',
        last_name: nameParts.slice(1).join(' ') || 'User',
        email: input.customerEmail || 'student@example.com',
        phone_number: normalizeEgPhone(input.customerPhone ?? input.msisdn),
        building: 'NA',
        floor: 'NA',
        apartment: 'NA',
        city: 'Cairo',
        country: 'EG',
        street: 'NA',
        shipping_method: 'NA',
      },
      notification_url: notificationUrl,
      // The wallet page is Paymob's own, so this is the only way the student
      // comes back to /payment/return instead of our site root.
      redirection_url: input.redirectUrl ?? config.redirectionUrl,
    });

    const wallet = await payWithWallet(paymentKey.token, input.msisdn);

    return {
      success: true,
      provider: 'paymob',
      approvalUrl: wallet.redirectUrl,
      paymentReference: String(order.id),
      providerOrderReference: String(order.id),
      metadata: {
        amountCents,
        currency: input.currency,
        merchantOrderId: input.orderId,
        paymobOrderId: order.id,
        walletIntegrationId: creds.walletIntegrationId,
        // Only the tail of the number is kept: enough to match a complaint,
        // not enough to be a stored wallet number.
        walletLast4: input.msisdn.slice(-4),
      },
    };
  }

  /**
   * Create a Paymob payment via the Accept API.
   *
   * Flow:
   *   1. Get auth token (POST /api/auth/tokens with API key)
   *   2. Create order (POST /api/ecommerce/orders with merchant_order_id = our UUID)
   *   3. Get payment key (POST /api/acceptance/payment_keys with integration_id)
   *   4. Build iframe URL (redirect student to hosted checkout)
   */
  async createPayment(
    input: CreatePaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<CreatePaymentResult> {
    const creds = castCredentials(credentials);
    const config = castConfiguration(configuration);

    // Validate amount
    if (input.amount <= 0) {
      throw new PaymentCreationFailedError('paymob', 'Amount must be > 0');
    }
    if (!input.currency || input.currency.length !== 3) {
      throw new PaymentCreationFailedError('paymob', `Invalid currency: ${input.currency}`);
    }

    const amountCents = toCents(input.amount);
    // Determine the payment method (default: card).
    // Each payment method in Paymob has its OWN integration ID + iframe ID.
    // Card: uses `integrationIds[0]` + `iframeId`
    // Wallet: uses `walletIntegrationId` + `walletIframeId`
    const paymentMethod = input.paymentMethod ?? 'card';

    let integrationId: number;
    let iframeId: number;

    if (paymentMethod === 'wallet') {
      // Wallet payment — require walletIntegrationId
      if (!creds.walletIntegrationId) {
        throw new GatewayConfigurationInvalidError(
          'paymob',
          'Wallet payment is not configured — set walletIntegrationId in gateway credentials',
        );
      }
      // The credential may have been saved as text ("6085002"). The Intention
      // API only accepts the id as a NUMBER: the same id sent as a string is
      // answered with 404 "Integration ID/Name does not exist in our system".
      integrationId = Number(creds.walletIntegrationId);
      if (!Number.isFinite(integrationId) || integrationId <= 0) {
        throw new GatewayConfigurationInvalidError(
          'paymob',
          'Wallet integration ID must be a number',
        );
      }
      // Wallet iframe ID: use the dedicated walletIframeId if set,
      // otherwise fall back to the card iframeId (some Paymob accounts
      // share the iframe across integrations).
      iframeId = creds.walletIframeId ?? creds.iframeId ?? integrationId;
    } else {
      // Card payment (default). Same reason as the wallet id above: the
      // Intention API rejects an integration id sent as text.
      integrationId = Number(creds.integrationIds![0]); // first card integration ID
      if (!Number.isFinite(integrationId) || integrationId <= 0) {
        throw new GatewayConfigurationInvalidError(
          'paymob',
          'Card integration ID must be a number',
        );
      }
      iframeId = creds.iframeId ?? integrationId;
    }

    // Build notification_url with gateway_id (for gateway snapshot)
    const notificationUrl = config.gatewayId
      ? appendGatewayIdToUrl(config.notificationUrl, config.gatewayId)
      : config.notificationUrl;

    // Build redirection_url (where Paymob redirects the student's BROWSER
    // after payment). This is for UX only — the webhook is the source of
    // truth. The student lands here with `?payment_callback=success`
    // query param so the frontend knows to refresh + show the activated
    // subscription.
    const redirectionUrl = input.redirectUrl ?? config.redirectionUrl;

    // Build billing_data (required by Accept API + Intention API — ALL fields must be present).
    // Paymob returns HTTP 400/500 if any required billing_data field is missing
    // OR if the phone number format is invalid (not E.164) OR if the email
    // format is not a valid public TLD.
    // We provide defaults for fields the student didn't fill in.
    const billingData: Record<string, string> = {
      first_name: 'Student',
      last_name: 'User',
      // v110: use a valid public-TLD email — '.local' TLD was rejected by
      // Paymob's email validation (HTTP 400 "invalid email").
      email: input.customerEmail || 'student@example.com',
      phone_number: normalizeEgPhone(input.customerPhone),
      building: 'NA',
      floor: 'NA',
      apartment: 'NA',
      city: 'Cairo',
      country: 'EG',
      street: 'NA',
      shipping_method: 'NA',
    };
    if (input.customerName) {
      const parts = input.customerName.trim().split(/\s+/);
      billingData.first_name = parts[0] || 'Student';
      billingData.last_name = parts.slice(1).join(' ') || 'User';
    }

    // ── NEW PATH: Intention API (preferred) ──
    //
    // The Intention API supports per-transaction `notification_url` AND
    // `redirection_url`. This means:
    //   - Paymob POSTs the webhook to OUR URL after payment (no need to
    //     configure account-level webhook URL in Paymob Dashboard)
    //   - Paymob redirects the student back to OUR app after payment
    //     (no need to configure account-level redirect URL)
    //
    // Requires: publicKey (from Paymob Dashboard → Settings → Account Info
    // → API Keys → "Public Key"). The publicKey is safe to expose
    // client-side; it's only used to BUILD the checkout URL, not to
    // authenticate API calls (those use the secretKey).
    //
    if (creds.publicKey) {
      console.info('[paymob:debug] using Intention API (publicKey is set)');

      const intention = await createIntention(creds.secretKey, {
        amount: amountCents,
        currency: input.currency,
        payment_methods: [integrationId],
        // v110: REMOVED items[] entirely — the Intention API's items[] field
        // is OPTIONAL. The top-level `amount` is sufficient for Paymob to
        // process the payment. Including items[] was causing HTTP 400
        // because Paymob strictly validates the items schema (field names,
        // amount matching, etc.) and the exact field name requirement
        // varies by account configuration.
        // By removing items[], we eliminate the entire class of validation
        // errors related to items[]. The student still sees the course
        // name + amount in OUR payment dialog (not in Paymob's checkout).
        billing_data: billingData,
        extras: {
          merchant_order_id: input.orderId, // our internal UUID/session_id
          payment_method: paymentMethod,
        },
        special_reference: buildAttemptReference(input.orderId), // unique per attempt; webhook strips the suffix to find the order
        expiration: 3600,
        notification_url: notificationUrl, // Paymob POSTs the webhook here
        redirection_url: redirectionUrl,    // Paymob redirects the student here
      });

      const checkoutUrl = buildUnifiedCheckoutUrl(creds.publicKey, intention.client_secret);

      return {
        success: true,
        provider: 'paymob',
        paymentReference: intention.id, // Intention ID
        providerOrderReference: String(intention.intention_order_id ?? intention.id),
        checkoutUrl,
        clientSecret: intention.client_secret,
        expiresAt: undefined,
        metadata: {
          amountCents,
          currency: input.currency,
          merchantOrderId: input.orderId,
          intentionId: intention.id,
          intentionOrderId: intention.intention_order_id,
          integrationId,
          paymentMethod,
          notificationUrl,
          redirectionUrl,
          apiFlow: 'intention',
          // Safe client-side by design: the browser needs it to render the
          // embedded Pixel form. The secret key never leaves the server.
          publicKey: creds.publicKey,
        },
      };
    }

    // ── FALLBACK PATH: Accept API (3-step flow) ──
    //
    // Used when publicKey is NOT set. This is the legacy flow.
    // NOTE: The Accept API does NOT support per-transaction notification_url
    // for the webhook. The webhook will only fire if the account-level
    // webhook URL is configured in Paymob Dashboard → Settings →
    // Account Info. The `notification_url` sent in payment_keys is
    // ignored by the Accept API for webhook purposes.
    //
    console.info('[paymob:debug] using Accept API (no publicKey set — falling back to legacy 3-step flow)');

    // ── Step 1: Get auth token ──
    const authToken = await getAuthToken(creds.apiKey ?? creds.secretKey);

    // ── Step 2: Create order ──
    // CRITICAL: Paymob's Accept API expects `amount_cents` (not `amount`)
    // for each item. Using `amount` here caused HTTP 500 on some merchant
    // accounts that strictly validate the schema.
    const order = await createOrder(authToken, {
      amount_cents: amountCents,
      currency: input.currency,
      merchant_order_id: input.orderId, // our internal UUID or session_id
      items: [
        {
          name: input.description || 'Course Subscription',
          amount_cents: amountCents,
          quantity: 1,
        },
      ],
    });

    // ── Step 3: Get payment key ──
    const paymentKey = await getPaymentKey(authToken, {
      amount_cents: amountCents,
      order_id: order.id,
      currency: input.currency,
      integration_id: integrationId,
      billing_data: billingData,
      // NOTE: The Accept API does NOT honor per-transaction notification_url
      // for the webhook. The webhook URL must be configured at the account
      // level in Paymob Dashboard → Settings → Account Info.
      // We still send it here in case Paymob honors it in the future.
      notification_url: notificationUrl,
    });

    // ── Step 4: Build iframe URL ──
    // Use the iframeId (NOT the integration ID) — they are different
    // values on most Paymob accounts.
    const checkoutUrl = buildIframeUrl(iframeId, paymentKey.token);

    return {
      success: true,
      provider: 'paymob',
      paymentReference: String(order.id), // Paymob order ID (numeric)
      providerOrderReference: String(order.id),
      checkoutUrl,
      clientSecret: paymentKey.token,
      expiresAt: undefined,
      metadata: {
        amountCents,
        currency: input.currency,
        merchantOrderId: input.orderId,
        paymobOrderId: order.id,
        integrationId,
        iframeId,
        paymentMethod,
        notificationUrl,
      },
    };
  }

  /**
   * Verify a Paymob transaction's status.
   *
   * Calls the Accept API's transaction endpoint to check the current
   * payment status. This is NOT the primary verification method —
   * the webhook callback (HMAC-verified) is the source of truth.
   */
  async verifyPayment(
    input: VerifyPaymentInput,
    credentials: GatewayCredentials,
    _configuration?: GatewayConfiguration,
  ): Promise<VerifyPaymentResult> {
    const creds = castCredentials(credentials);

    if (!input.paymentReference) {
      throw new PaymentVerificationFailedError('paymob', 'Missing paymentReference (transaction ID)');
    }

    // Get auth token + transaction status
    const authToken = await getAuthToken(creds.apiKey ?? creds.secretKey);
    const tx = await getTransaction(authToken, input.paymentReference);

    const status: PaymentStatus = tx.is_refunded ? 'refunded' : tx.success ? 'paid' : tx.pending ? 'pending' : 'failed';

    return {
      success: status === 'paid',
      status,
      amount: tx.amount_cents ? tx.amount_cents / 100 : 0,
      currency: tx.currency || 'EGP',
      providerTransactionId: String(tx.id),
      paidAt: status === 'paid' ? new Date().toISOString() : undefined,
      metadata: {
        transactionId: tx.id,
        merchantOrderId: tx.order?.merchant_order_id,
      },
    };
  }

  /**
   * Refund a successful Paymob transaction (full or partial).
   * paymentReference = the Paymob transaction id of the original payment.
   * Paymob returns the refund as a new transaction; success=true or
   * pending=true both mean Paymob accepted the request.
   */
  async refundPayment(
    input: RefundInput,
    credentials: GatewayCredentials,
    _configuration?: GatewayConfiguration,
  ): Promise<RefundResult> {
    const creds = castCredentials(credentials);
    const txId = Number(paymobTransactionIdFromReference(input.paymentReference));
    if (!Number.isInteger(txId) || txId <= 0) {
      throw new PaymentVerificationFailedError('paymob', 'Invalid Paymob transaction id for refund');
    }
    const amountCents = toCents(input.amount);
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new PaymentVerificationFailedError('paymob', 'Invalid refund amount');
    }
    const r = await refundTransaction(creds.secretKey, creds.apiKey, txId, amountCents);
    const accepted = r.success || r.pending;
    return {
      success: accepted,
      refundReference: r.id !== undefined ? String(r.id) : undefined,
      amount: input.amount,
      status: r.success ? 'completed' : r.pending ? 'pending' : 'failed',
    };
  }

  /**
   * Handle a Paymob webhook callback.
   *
   * HMAC verification is UNCHANGED — the callback format is the same
   * for both Intention API and Accept API.
   *
   * The only difference: the Accept API callback uses
   * `obj.order.merchant_order_id` (our UUID) instead of
   * `obj.special_reference`. The adapter now checks BOTH.
   */
  async handleWebhook(
    input: WebhookInput,
    credentials: GatewayCredentials,
    _configuration?: GatewayConfiguration,
  ): Promise<WebhookResult> {
    const creds = castCredentials(credentials);

    // Parse the callback body
    let payload: PaymobCallbackPayload;
    try {
      payload = JSON.parse(input.rawBody) as PaymobCallbackPayload;
    } catch {
      throw new WebhookVerificationFailedError('paymob', 'Invalid JSON in callback body');
    }

    // Paymob sends the transaction-callback HMAC as a URL query parameter
    // (?hmac=...), not in the JSON body. The webhook route forwards it via
    // metadata — merge it so verification can run (previously every real
    // callback was rejected as "missing hmac").
    if (!payload.hmac && typeof input.metadata?.hmac === 'string' && input.metadata.hmac) {
      payload.hmac = input.metadata.hmac;
    }

    // Verify HMAC — CRITICAL security check (UNCHANGED)
    verifyPaymobHmac(payload, creds.hmacSecret);

    // Extract payment details from the verified callback
    const obj = payload.obj as Record<string, unknown> | undefined;
    if (!obj) {
      throw new WebhookVerificationFailedError('paymob', 'Callback obj missing after HMAC verification');
    }

    // Extract the internal order reference.
    // Try BOTH formats:
    //   - Intention API: obj.special_reference OR obj.order.special_reference
    //   - Accept API: obj.order.merchant_order_id OR obj.merchant_order_id
    const rawOrderRef = obj.special_reference as string | undefined
      || (obj.order && typeof obj.order === 'object'
        ? (obj.order as Record<string, unknown>)?.special_reference as string | undefined
          || (obj.order as Record<string, unknown>)?.merchant_order_id as string | undefined
        : undefined)
      || (obj.merchant_order_id as string | undefined)
      || undefined;
    const orderRef = stripAttemptSuffix(rawOrderRef);

    // Map the payment status
    const success = obj.success === true || obj.success === 'true';
    const pending = obj.pending === true || obj.pending === 'true';
    const isRefunded = obj.is_refunded === true || obj.is_refunded === 'true';
    // A refund is its own Paymob transaction (is_refund) pointing at the original one.
    // It must never be read as a new payment.
    const isRefundTxn = obj.is_refund === true || obj.is_refund === 'true';

    let status: PaymentStatus;
    if (isRefunded || isRefundTxn) {
      status = 'refunded';
    } else if (success) {
      status = 'paid';
    } else if (pending) {
      status = 'pending';
    } else {
      status = 'failed';
    }

    // Extract amount (cents → major units)
    const amountCents = typeof obj.amount_cents === 'number'
      ? obj.amount_cents
      : typeof obj.amount === 'number'
        ? obj.amount
        : undefined;
    const amount = amountCents !== undefined ? amountCents / 100 : undefined;

    const currency = obj.currency as string | undefined;

    // Extract transaction ID
    const providerTransactionId = obj.id !== undefined ? String(obj.id) : undefined;

    return {
      success: success,
      provider: 'paymob',
      orderId: orderRef,  // the internal order UUID or session_id
      paymentReference: providerTransactionId,
      providerTransactionId,
      amount,
      currency,
      status,
      paidAt: success ? new Date().toISOString() : undefined,
      metadata: {
        callbackType: payload.type,
        merchantOrderId: orderRef,
        integrationId: obj.integration_id,
        paymentMethod: paymentMethodFromSourceData(obj.source_data),
        isRefund: isRefundTxn,
        refundSucceeded: isRefundTxn ? success : undefined,
        parentTransactionId: isRefundTxn
          ? (obj.parent_transaction !== undefined && obj.parent_transaction !== null
            ? String(typeof obj.parent_transaction === 'object' ? (obj.parent_transaction as Record<string, unknown>).id : obj.parent_transaction)
            : undefined)
          : undefined,
      },
    };
  }

  /**
   * Test the connection to Paymob.
   *
   * ACTUAL connection test (not just format check). Calls Paymob's
   * /api/auth/tokens endpoint with the API key. If Paymob returns a
   * token, the API key is valid and the account is reachable.
   *
   * This is a stronger test than the previous version (which only
   * checked the format of the credentials). It catches:
   *   - Invalid API keys
   *   - Account suspended / disabled
   *   - Network connectivity issues
   *   - Paymob API outage
   *
   * It does NOT test integration IDs or HMAC (those are validated
   * only when a real payment is created or a webhook is received).
   */
  async testConnection(
    credentials: GatewayCredentials,
    _configuration?: GatewayConfiguration,
  ): Promise<GatewayConnectionTestResult> {
    try {
      const creds = castCredentials(credentials);

      // When publicKey is set, checkout uses the Intention API — so the
      // connection test must validate THAT path, not the legacy one.
      // The legacy /api/auth/tokens endpoint accepts the OLD "API Key"
      // (ZXlK...), so it can report success while every real checkout
      // fails with HTTP 401 ("Authentication credentials were not
      // provided."). Probe the exact endpoint checkout uses.
      if (creds.publicKey) {
        let probe;
        try {
          probe = await probeIntentionAuth(creds.secretKey);
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unknown error';
          return {
            success: false,
            provider: 'paymob',
            message: `فشل الاتصال بـ Paymob: ${msg}`,
            testedAt: new Date().toISOString(),
          };
        }
        if (!probe.ok) {
          return {
            success: false,
            provider: 'paymob',
            message:
              'مفتاح Paymob السري (Secret Key) غير صالح — بوابة الدفع رفضته (HTTP 401). انسخ "Secret Key" من Paymob Dashboard → Settings → Account Info → API Keys، وليس "API Key" القديم (ZXlK...).',
            testedAt: new Date().toISOString(),
          };
        }
        return {
          success: true,
          provider: 'paymob',
          message: 'تم الاتصال بـ Paymob بنجاح. الـ Secret Key صالح لمسار الدفع المستخدم (Intention API).',
          testedAt: new Date().toISOString(),
        };
      }

      // Legacy fallback (no publicKey): checkout uses the 3-step Accept
      // API, so validate the key against /api/auth/tokens.
      let token: string;
      try {
        token = await getAuthToken(creds.apiKey ?? creds.secretKey);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unknown error';
        return {
          success: false,
          provider: 'paymob',
          message: `فشل الاتصال بـ Paymob: ${msg}`,
          testedAt: new Date().toISOString(),
        };
      }

      if (!token || token.length < 10) {
        return {
          success: false,
          provider: 'paymob',
          message: 'Paymob returned an invalid auth token',
          testedAt: new Date().toISOString(),
        };
      }

      // All checks passed
      return {
        success: true,
        provider: 'paymob',
        message: 'تم الاتصال بـ Paymob بنجاح. مفتاح API صالح.',
        testedAt: new Date().toISOString(),
      };
    } catch (err) {
      return {
        success: false,
        provider: 'paymob',
        message: err instanceof Error ? err.message : 'Configuration validation failed',
        testedAt: new Date().toISOString(),
      };
    }
  }
}
