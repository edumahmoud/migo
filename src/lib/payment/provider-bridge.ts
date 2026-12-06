/**
 * Payment provider bridge — the one place the payment routes talk to a gateway.
 *
 * Routes used to import Paymob's client and HMAC helpers directly, so every new
 * provider meant editing the routes again. They now ask the gateway row's own
 * adapter (through the registry) for everything provider-specific:
 *
 *   - which payment methods it offers            → listProviderMethods
 *   - the order ref in a redirect back to us     → providerRedirectOrderRef
 *   - whether that redirect is signed and paid   → verifyProviderRedirect
 *   - its transactions for one of its orders     → listProviderTransactions
 *   - its own record for one transaction         → inspectProviderPayment
 *   - the transaction id inside our stored ref   → providerTransactionRef
 *   - the payment method from a callback payload → providerPaymentMethod
 *
 * A new provider is one adapter file plus its schema entry; these functions
 * need no change.
 */

import { GatewayRegistry } from './registry';
import { resolveGatewayById, resolveDefaultGateway, type ResolvedAdapter } from './resolver';
import type {
  GatewayConfiguration,
  GatewayCredentials,
  PaymentGateway,
  PaymentMethodId,
  ProviderPaymentFacts,
  ProviderTransaction,
  RedirectVerificationResult,
  StoredPaymentMethod,
} from './types';

/** The adapter registered for a provider, or null when there is none. */
export function adapterFor(provider: string): PaymentGateway | null {
  if (!GatewayRegistry.has(provider)) return null;
  return GatewayRegistry.get(provider);
}

/**
 * The gateway that created a payment: the order's own gateway snapshot first,
 * then the default gateway. Same order of preference the routes used before.
 */
export async function gatewayForOrder(order: { gateway_id?: string | null }): Promise<ResolvedAdapter> {
  return order.gateway_id ? resolveGatewayById(order.gateway_id) : resolveDefaultGateway();
}

/** Payment methods a gateway offers with its saved settings. */
export function listProviderMethods(
  provider: string,
  credentials: GatewayCredentials,
  configuration?: GatewayConfiguration,
): PaymentMethodId[] {
  const adapter = adapterFor(provider);
  if (!adapter?.listMethods) return [];
  try {
    return adapter.listMethods(credentials, configuration);
  } catch {
    // A broken settings blob must not take the checkout down.
    return [];
  }
}

/** The provider order ref carried by a redirect back to us, or null. */
export function providerRedirectOrderRef(provider: string, params: Record<string, string>): string | null {
  const adapter = adapterFor(provider);
  return adapter?.extractRedirectOrderRef ? adapter.extractRedirectOrderRef(params) : null;
}

/** Verify a signed redirect. Null when the gateway has no redirect to verify. */
export async function verifyProviderRedirect(
  gateway: ResolvedAdapter,
  params: Record<string, string>,
): Promise<RedirectVerificationResult | null> {
  const adapter = gateway.adapter;
  if (!adapter.verifyRedirect) return null;
  return adapter.verifyRedirect(params, gateway.gateway.credentials, gateway.gateway.configuration);
}

/** The provider's transactions for one of its orders (empty when it cannot tell us). */
export async function listProviderTransactions(
  gateway: ResolvedAdapter,
  providerOrderRef: string,
): Promise<ProviderTransaction[]> {
  const adapter = gateway.adapter;
  if (!adapter.listTransactions) return [];
  return adapter.listTransactions(providerOrderRef, gateway.gateway.credentials, gateway.gateway.configuration);
}

/** One transaction by id (empty when the gateway cannot look one up). */
export async function getProviderTransaction(
  gateway: ResolvedAdapter,
  transactionRef: string,
): Promise<ProviderTransaction | null> {
  const adapter = gateway.adapter;
  if (!adapter.getTransaction) return null;
  return adapter.getTransaction(transactionRef, gateway.gateway.credentials, gateway.gateway.configuration);
}

/** The provider's own record for a transaction. */
export async function inspectProviderPayment(
  gateway: ResolvedAdapter,
  transactionRef: string,
): Promise<ProviderPaymentFacts> {
  const adapter = gateway.adapter;
  if (!adapter.inspectPayment) return { checked: false, refundedCents: null, isRefunded: null };
  try {
    return await adapter.inspectPayment(transactionRef, gateway.gateway.credentials, gateway.gateway.configuration);
  } catch {
    // Inquiry is a confirmation channel, never a blocker.
    return { checked: false, refundedCents: null, isRefunded: null };
  }
}

/**
 * The transaction id inside the reference we stored in provider_payment_id.
 * With no known provider, our own "<id>:<orderUuid>" form is split generically.
 */
export function providerTransactionRef(provider: string | null | undefined, reference: string | null | undefined): string | null {
  if (!reference) return null;
  const adapter = provider ? adapterFor(provider) : null;
  if (adapter?.parsePaymentReference) return adapter.parsePaymentReference(reference);
  const [head] = reference.split(':');
  return /^[0-9]+$/.test(head) ? head : reference;
}

/** The payment method (kind + masked number) from a provider callback payload. */
export function providerPaymentMethod(
  provider: string,
  data: unknown,
): StoredPaymentMethod | undefined {
  const adapter = adapterFor(provider);
  return adapter?.paymentMethodFromData ? adapter.paymentMethodFromData(data) : undefined;
}
