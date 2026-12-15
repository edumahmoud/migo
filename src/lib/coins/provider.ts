import '@/lib/payment/providers/all';
import { decrypt } from '@/lib/payment/crypto';
import { GatewayRegistry } from '@/lib/payment/registry';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * The provider bridge for Coins.
 *
 * It reuses the payment adapters and the encrypted gateway row, and nothing else: it never touches
 * `orders`, the subscription activation RPC or the course webhook. Only a gateway whose row says
 * environment = 'sandbox' can be used, so a live credential cannot be reached by this rail even by
 * mistake, and with no gateway configured the caller falls back to the mock checkout.
 */
export interface CoinCheckoutSession {
  provider: string;
  gatewayId: string;
  checkoutUrl: string;
  providerOrderReference?: string;
}

export function coinsProviderName(): string | null {
  const name = process.env.COINS_PROVIDER?.trim();
  return name ? name : null;
}

export async function createCoinCheckout(input: {
  coinOrderId: string;
  amount: number;
  currency: string;
  customerEmail?: string;
  customerName?: string;
  redirectUrl: string;
}): Promise<CoinCheckoutSession | null> {
  const provider = coinsProviderName();
  if (!provider) return null;

  const { data } = await supabaseServer
    .from('payment_gateways')
    .select('id, provider, environment, is_enabled, credentials_encrypted, configuration_encrypted')
    .eq('provider', provider)
    .eq('environment', 'sandbox')
    .eq('is_enabled', true)
    .maybeSingle();

  const gateway = data as {
    id: string; provider: string; environment: string; is_enabled: boolean;
    credentials_encrypted: string | null; configuration_encrypted: string | null;
  } | null;
  if (!gateway || !gateway.credentials_encrypted) return null;

  const adapter = GatewayRegistry.get(provider as never);
  if (!adapter) return null;

  const credentials = JSON.parse(decrypt(gateway.credentials_encrypted)) as Record<string, unknown>;
  const configuration = gateway.configuration_encrypted
    ? (JSON.parse(decrypt(gateway.configuration_encrypted)) as Record<string, unknown>)
    : undefined;

  const result = await adapter.createPayment(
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
    credentials,
    configuration,
  );

  if (!result.success || !result.checkoutUrl) return null;
  return {
    provider: gateway.provider,
    gatewayId: gateway.id,
    checkoutUrl: result.checkoutUrl,
    providerOrderReference: result.providerOrderReference,
  };
}

/** Ask the provider what really happened to a coin payment (used by the reconciliation cron). */
export async function verifyCoinPayment(input: {
  provider: string;
  paymentReference: string;
  providerOrderReference?: string | null;
}): Promise<{ status: string; transactionId?: string; amount?: number; currency?: string } | null> {
  const { data } = await supabaseServer
    .from('payment_gateways')
    .select('id, provider, environment, credentials_encrypted, configuration_encrypted')
    .eq('provider', input.provider)
    .eq('environment', 'sandbox')
    .maybeSingle();
  const gateway = data as { credentials_encrypted: string | null; configuration_encrypted: string | null } | null;
  if (!gateway?.credentials_encrypted) return null;

  const adapter = GatewayRegistry.get(input.provider as never);
  if (!adapter || !adapter.capabilities.supportsVerify) return null;

  const credentials = JSON.parse(decrypt(gateway.credentials_encrypted)) as Record<string, unknown>;
  const configuration = gateway.configuration_encrypted
    ? (JSON.parse(decrypt(gateway.configuration_encrypted)) as Record<string, unknown>)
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
