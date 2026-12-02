/**
 * v210: gateway fees belong to a specific payment gateway (fee_catalog.gateway_provider).
 * A fee with a NULL provider applies to every gateway (tax, other fees).
 * The fee snapshot is taken when the order is created, using the gateway that /pay will use.
 */
import { supabaseServer } from '@/lib/supabase-server';

let defaultProviderCache: { at: number; provider: string | null } | null = null;

/** Provider ('paymob', 'fawry', ...) of the default gateway. Cached 30s per instance. */
export async function getDefaultGatewayProvider(): Promise<string | null> {
  if (defaultProviderCache && Date.now() - defaultProviderCache.at < 30_000) return defaultProviderCache.provider;
  const { data } = await supabaseServer
    .from('payment_gateways')
    .select('provider')
    .eq('is_default', true)
    .maybeSingle();
  const provider = (data as { provider: string } | null)?.provider ?? null;
  defaultProviderCache = { at: Date.now(), provider };
  return provider;
}

/** Keeps fees that apply to every gateway, or to the given provider. */
export function feeAppliesToProvider(feeProvider: string | null | undefined, provider: string | null): boolean {
  return !feeProvider || feeProvider === provider;
}

/**
 * Guard used by the /pay routes: the fees snapshotted on the order(s) must come from the gateway
 * that is about to be charged. Returns an Arabic error message on mismatch, otherwise null.
 */
export async function checkOrderFeesMatchGateway(
  orderIds: string[],
  gatewayId: string | undefined,
): Promise<string | null> {
  if (orderIds.length === 0) return null;
  const { data: rows } = await supabaseServer
    .from('order_fees')
    .select('gateway_provider')
    .in('order_id', orderIds)
    .not('gateway_provider', 'is', null);
  const providers = new Set(((rows ?? []) as Array<{ gateway_provider: string }>).map((r) => r.gateway_provider));
  if (providers.size === 0) return null;
  let provider: string | null = null;
  if (gatewayId) {
    const { data } = await supabaseServer.from('payment_gateways').select('provider').eq('id', gatewayId).maybeSingle();
    provider = (data as { provider: string } | null)?.provider ?? null;
  } else {
    provider = await getDefaultGatewayProvider();
  }
  if (provider && [...providers].every((p) => p === provider)) return null;
  return 'رسوم هذا الطلب محسوبة لبوابة دفع مختلفة. ألغِ الطلب وأنشئه من جديد قبل الدفع.';
}
