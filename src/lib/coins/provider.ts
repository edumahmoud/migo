import '@/lib/payment/providers/all';
import { decrypt } from '@/lib/payment/crypto';
import { GatewayRegistry } from '@/lib/payment/registry';
import { supabaseServer } from '@/lib/supabase-server';
import type { CoinGateway } from '@/lib/coins/gateway';

/**
 * The provider bridge for Coins.
 *
 * It reuses the payment adapters and the encrypted gateway row, and nothing else: it never touches
 * `orders`, the subscription activation RPC or the course webhook. The gateway is chosen by
 * `resolveCoinGateway()` — the enabled sandbox gateway, the default one when several are enabled —
 * so the rail follows whatever gateway the platform has switched on instead of naming a provider.
 *
 * Confirmation is the provider's own read-back (`verifyPayment`), never the shared course callback:
 * a shared merchant account must not pull the coin rail onto the subscription path.
 */
export interface CoinCheckoutSession {
  provider: string;
  gatewayId: string;
  checkoutUrl: string;
  /** The provider's payment id (Kashier session id, Paymob order id) — what verification reads back. */
  paymentReference?: string;
  providerOrderReference?: string;
}

export async function createCoinCheckout(
  input: {
    coinOrderId: string;
    amount: number;
    currency: string;
    customerEmail?: string;
    customerName?: string;
    redirectUrl: string;
  },
  gateway: CoinGateway,
): Promise<CoinCheckoutSession | null> {
  const result = await gateway.adapter.createPayment(
    {
      orderId: input.coinOrderId,
      amount: input.amount,
      currency: input.currency,
      customerEmail: input.customerEmail,
      customerName: input.customerName,
      description: 'شحن كوينز AttenDo',
      redirectUrl: input.redirectUrl,
      // The rail is stated in metadata so a provider dashboard can tell coin top-ups apart.
      metadata: { rail: 'coins', coin_order_id: input.coinOrderId },
    },
    gateway.credentials,
    gateway.configuration,
  );

  if (!result.success || !result.checkoutUrl) return null;
  return {
    provider: gateway.provider,
    gatewayId: gateway.id,
    checkoutUrl: result.checkoutUrl,
    paymentReference: result.paymentReference,
    providerOrderReference: result.providerOrderReference,
  };
}

/**
 * Ask the provider what really happened to a coin payment (used by the reconciliation cron).
 *
 * The order carries the gateway and provider it was created with, so a retry after a default-gateway
 * switch still asks the gateway that actually took the payment.
 */
export async function verifyCoinPayment(input: {
  provider: string;
  paymentReference: string;
  providerOrderReference?: string | null;
  gatewayId?: string | null;
}): Promise<{ status: string; transactionId?: string; amount?: number; currency?: string } | null> {
  let query = supabaseServer
    .from('payment_gateways')
    .select('id, provider, environment, credentials_encrypted, configuration_encrypted');

  query = input.gatewayId
    ? query.eq('id', input.gatewayId)
    : query.eq('provider', input.provider).eq('environment', 'sandbox');

  const { data } = await query.maybeSingle();
  const gateway = data as { credentials_encrypted: string | null; configuration_encrypted: string | null } | null;
  if (!gateway?.credentials_encrypted) return null;

  const adapter = GatewayRegistry.get(input.provider as never);
  if (!adapter || !adapter.capabilities.supportsVerify) return null;

  const credentials = decrypt(gateway.credentials_encrypted);
  const configuration = gateway.configuration_encrypted
    ? decrypt(gateway.configuration_encrypted)
    : undefined;

  const result = await adapter.verifyPayment(
    { paymentReference: input.paymentReference, providerOrderReference: input.providerOrderReference ?? undefined },
    credentials,
    configuration,
  );
  return {
    status: result.status,
    transactionId: result.providerTransactionId,
    amount: result.amount,
    currency: result.currency,
  };
}

/**
 * Read an order-level answer from the provider when the session read-back cannot decide.
 *
 * WHY: GET /v3/payment/sessions/{id}/payment answers only SUCCESS/FAILURE/pending, and on a
 * Kashier test-mode session it kept answering something that never maps to paid — eight minutes
 * after a payment its own webhook had already verified. The order-level lookup keys on the
 * merchant order id we sent (already stored as provider_order_ref) and needs no session id, so it
 * still settles a paid order when the session endpoint is useless.
 */
export async function verifyCoinOrderByReference(input: {
  provider: string;
  providerOrderReference: string;
  gatewayId?: string | null;
}): Promise<{ paid: boolean; transactionId?: string; amount?: number; currency?: string } | null> {
  let query = supabaseServer
    .from('payment_gateways')
    .select('id, provider, environment, credentials_encrypted, configuration_encrypted');

  query = input.gatewayId
    ? query.eq('id', input.gatewayId)
    : query.eq('provider', input.provider).eq('environment', 'sandbox');

  const { data } = await query.maybeSingle();
  const gateway = data as { credentials_encrypted: string | null; configuration_encrypted: string | null } | null;
  if (!gateway?.credentials_encrypted) return null;

  const adapter = GatewayRegistry.get(input.provider as never);
  if (!adapter || typeof adapter.listTransactions !== 'function') return null;

  const credentials = decrypt(gateway.credentials_encrypted);
  const configuration = gateway.configuration_encrypted ? decrypt(gateway.configuration_encrypted) : undefined;

  try {
    const transactions = await adapter.listTransactions(input.providerOrderReference, credentials, configuration);
    const paidTx = (transactions || []).find((tx) => tx.success === true);
    if (!paidTx) return null;
    return {
      paid: true,
      transactionId: paidTx.id,
      amount: typeof paidTx.amountCents === 'number' ? paidTx.amountCents / 100 : undefined,
      currency: paidTx.currency,
    };
  } catch {
    return null;
  }
}
