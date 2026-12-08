/**
 * Payment Gateway Core — Type Definitions
 *
 * All types in this file are provider-agnostic. No Paymob, Fawry,
 * or any other provider-specific fields exist here.
 *
 * Provider-specific data (API keys, integration IDs, etc.) is
 * stored encrypted in the database and accessed only inside the
 * adapter via the GatewayCredentials container.
 */

import type { StoredPaymentMethod } from './payment-method';

// ─── Provider identifiers (extensible — new providers added in future) ───
export type GatewayProvider = string; // 'paymob' | 'fawry' | 'stripe' | ...

export type { StoredPaymentMethod } from './payment-method';
export type GatewayEnvironment = 'sandbox' | 'live';

// ─── Capability flags — each gateway declares what it supports ───
export interface GatewayCapabilities {
  supportsRefund: boolean;
  supportsVerify: boolean;
  supportsWebhook: boolean;
  supportsTestConnection: boolean;
  supportsRedirectCheckout: boolean;
  supportsEmbeddedCheckout: boolean;
}

// ─── Gateway metadata (non-secret — safe to log + return in API responses) ───
export interface GatewayMetadata {
  id: string;  // DB UUID — needed by admin UI to call [id] endpoints
  provider: GatewayProvider;
  displayName: string;
  environment: GatewayEnvironment;
  isEnabled: boolean;
  isDefault: boolean;
  capabilities: GatewayCapabilities;
}

// ─── Credentials container (provider-specific, encrypted at rest) ───
// The actual fields are defined by each adapter. The PaymentService
// and GatewayResolver never inspect the contents of this object.
export interface GatewayCredentials {
  [key: string]: unknown;
}

// ─── Non-credential configuration (e.g., webhook_url, allowed_updates) ───
export interface GatewayConfiguration {
  [key: string]: unknown;
}

// ─── Payment creation ───
export interface CreatePaymentInput {
  orderId: string;              // internal order UUID
  amount: number;               // in major units (e.g., EGP, not cents)
  currency: string;            // ISO 4217 (EGP, USD, etc.)
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
  description?: string;
  redirectUrl?: string;         // post-payment redirect for redirect-checkout gateways
  metadata?: Record<string, unknown>;
  /**
   * The payment method the student selected at checkout.
   * - 'card' (default): Visa/Mastercard via the card integration
   * - 'wallet': Mobile wallet (Vodafone Cash, Etisalat Cash, etc.)
   *   via the wallet integration
   *
   * The adapter uses this to pick the correct integration ID + iframe ID
   * for gateways that require a per-method integration ID (e.g., Paymob
   * Accept API).
   *
   * Default: 'card' (backward-compatible with existing callers).
   */
  paymentMethod?: 'card' | 'wallet' | 'fawry';
}

export interface CreatePaymentResult {
  success: boolean;
  provider: GatewayProvider;
  gatewayId?: string;              // the resolved gateway's DB ID (for order linking — gateway snapshot)
  paymentReference?: string;       // gateway's payment ID
  providerOrderReference?: string; // gateway's order ID
  checkoutUrl?: string;            // for redirect-checkout gateways
  clientSecret?: string;           // for embedded-checkout gateways
  expiresAt?: string;              // ISO 8601 datetime
  metadata?: Record<string, unknown>; // provider-specific non-secret metadata
}

// ─── Payment verification ───
export interface VerifyPaymentInput {
  paymentReference: string;
  providerOrderReference?: string;
}

export interface VerifyPaymentResult {
  success: boolean;
  status: PaymentStatus;
  amount: number;
  currency: string;
  providerTransactionId?: string;
  paidAt?: string;
  metadata?: Record<string, unknown>;
}

// ─── Webhook handling ───
export interface WebhookInput {
  rawBody: string;
  headers: Record<string, string>;
  metadata?: Record<string, unknown>;
}

export interface WebhookResult {
  success: boolean;
  provider: GatewayProvider;
  orderId?: string;              // internal order ID (matched by the adapter)
  paymentReference?: string;     // gateway payment ID
  providerTransactionId?: string;
  amount?: number;
  currency?: string;
  status: PaymentStatus;
  paidAt?: string;
  metadata?: Record<string, unknown>;
}

// ─── Gateway connection test ───
export interface GatewayConnectionTestResult {
  success: boolean;
  provider: GatewayProvider;
  message: string;
  testedAt: string;              // ISO 8601
  details?: Record<string, unknown>;
}

// ─── Refund (capability-based — not all gateways support this) ───
export interface RefundInput {
  paymentReference: string;
  amount: number;                // partial or full
  reason?: string;
  metadata?: Record<string, unknown>;
}

export interface RefundResult {
  success: boolean;
  refundReference?: string;
  amount: number;
  status: 'pending' | 'completed' | 'failed';
  metadata?: Record<string, unknown>;
}

// ─── Mobile wallet payment (number typed by the student in our own UI) ───
//
// Some gateways can start a wallet payment from a number we collected, and the
// student approves it in the wallet app. The gateway returns the page to open
// (when the wallet needs one); confirmation is still the webhook's job.
export interface WalletPaymentInput {
  orderId: string;
  amount: number;               // major units
  currency: string;
  /** 11-digit local mobile number the student typed. */
  msisdn: string;
  customerEmail?: string;
  customerName?: string;
  customerPhone?: string;
  description?: string;
  redirectUrl?: string;
  /**
   * The provider order this order already has, when a previous wallet attempt
   * created one. Reusing it keeps a retry from failing on the provider's
   * duplicate-merchant-order check.
   */
  existingProviderOrderId?: string;
}

export interface WalletPaymentResult {
  success: boolean;
  provider: GatewayProvider;
  gatewayId?: string;
  /** Page the student opens to approve the payment, when the wallet needs one. */
  approvalUrl?: string;
  paymentReference?: string;
  providerOrderReference?: string;
  expiresAt?: string;
  metadata?: Record<string, unknown>;
}

// ─── Unified payment status (maps from provider-specific statuses) ───
export type PaymentStatus = 'paid' | 'pending' | 'failed' | 'cancelled' | 'refunded';

// ─── The core PaymentGateway interface ───
// Each adapter implements this interface. The PaymentService calls
// these methods — it never branches on provider name.
export interface PaymentGateway {
  readonly provider: GatewayProvider;
  readonly capabilities: GatewayCapabilities;

  createPayment(
    input: CreatePaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<CreatePaymentResult>;

  verifyPayment(
    input: VerifyPaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<VerifyPaymentResult>;

  handleWebhook(
    input: WebhookInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<WebhookResult>;

  testConnection(
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<GatewayConnectionTestResult>;

  // Optional capability — only present if capabilities.supportsRefund = true
  refundPayment?(
    input: RefundInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<RefundResult>;

  // ─── Optional provider hooks used by the shared payment routes ───
  // A route never asks "is this Paymob?" — it asks the gateway's adapter
  // through these hooks, so a new provider is one adapter file plus its
  // schema entry.

  /** Payment methods this gateway offers with its saved settings. */
  listMethods?(
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): PaymentMethodId[];

  /** The provider's order reference carried by a redirect back to us. */
  extractRedirectOrderRef?(params: Record<string, string>): string | null;

  /** Verify a signed redirect back from the gateway (throws nothing; returns validity). */
  verifyRedirect?(
    params: Record<string, string>,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<RedirectVerificationResult>;

  /** The provider's own list of transactions for one of its orders. */
  listTransactions?(
    providerOrderRef: string,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<ProviderTransaction[]>;

  /** One transaction by its id, when a redirect carries only the id. */
  getTransaction?(
    transactionRef: string,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<ProviderTransaction | null>;

  /** The provider's own record for one transaction (refund confirmation). */
  inspectPayment?(
    transactionRef: string,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<ProviderPaymentFacts>;

  /** The transaction id inside the reference we stored in provider_payment_id. */
  parsePaymentReference?(reference: string): string | null;

  /** Payment method + masked number from a provider callback payload. */
  paymentMethodFromData?(data: unknown): StoredPaymentMethod | undefined;

  /**
   * Start a mobile-wallet payment from a number the student typed in our own
   * UI. Only gateways that can do this implement it; the hosted checkout keeps
   * collecting the number itself everywhere else.
   */
  createWalletPayment?(
    input: WalletPaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<WalletPaymentResult>;
}

/** A payment method the checkout offers, as the gateway names it. */
export type PaymentMethodId = 'card' | 'wallet' | 'fawry' | (string & {});

/** One transaction as the provider reports it, normalised for our routes. */
export interface ProviderTransaction {
  id: string;
  success: boolean;
  /** The provider still considers the money flow undecided. */
  pending?: boolean;
  /** The provider says this transaction was refunded. */
  refunded?: boolean;
  amountCents: number;
  currency?: string;
  /** Our order id, when the provider echoes it back. */
  merchantOrderId?: string;
  /** Provider-specific method detail (card type, wallet, …). Never a full number. */
  sourceData?: unknown;
}

/** What a signed redirect from the gateway proves. */
export interface RedirectVerificationResult {
  /** The signature is the provider's own. */
  valid: boolean;
  /** The signed parameters say the payment went through. */
  successful: boolean;
  /** The provider's order reference (the key we stored in provider_order_ref). */
  providerOrderRef: string;
  /** The provider's transaction id. */
  transactionRef: string;
  amountCents: number;
  currency?: string;
}

/** The provider's record for one transaction. */
export interface ProviderPaymentFacts {
  checked: boolean;
  refundedCents: number | null;
  isRefunded: boolean | null;
  /** How the student paid, as the gateway reports it (masked; never a full number). */
  paymentMethod?: StoredPaymentMethod;
}
