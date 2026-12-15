import '@/lib/payment/providers/all';
import { decrypt } from '@/lib/payment/crypto';
import { GatewayRegistry } from '@/lib/payment/registry';
import { supabaseServer } from '@/lib/supabase-server';
import type { GatewayConfiguration, GatewayCredentials, PaymentGateway } from '@/lib/payment/types';

/**
 * Which gateway the Coins rail charges through.
 *
 * The user's rule is "the enabled gateway, whatever its type". So the rail does not name a
 * provider: it takes the sandbox gateways that are enabled, and if there is more than one it uses
 * the one marked default — the same choice the course checkout makes. Nothing here reads or writes
 * a gateway setting.
 *
 * Two capabilities are required, and only because of isolation:
 *   - a hosted checkout page (supportsRedirectCheckout), so the rail never builds its own card form;
 *   - the provider's own read-back (supportsVerify), so a coin payment can be confirmed without
 *     leaning on the course webhook, which is a shared, merchant-wide setting.
 * A provider that has the checkout but no read-back cannot be confirmed in isolation, so the rail
 * refuses it rather than borrowing the course callback.
 *
 * What is checked here is the adapter's *declared* capability, nothing more. Whether that read-back
 * actually answers for a real sandbox payment has not been exercised — no coin checkout has run
 * against a provider — so this is a gate on what the adapter says it can do, not proof that it does.
 */

export type CoinGatewayFailure =
  | 'no_enabled_gateway'
  | 'ambiguous_gateway'
  | 'unsupported_provider'
  | 'missing_credentials'
  | 'undecryptable_credentials';

export interface CoinGateway {
  id: string;
  provider: string;
  adapter: PaymentGateway;
  credentials: GatewayCredentials;
  configuration?: GatewayConfiguration;
}

export type CoinGatewayResolution =
  | { ok: true; gateway: CoinGateway }
  | { ok: false; reason: CoinGatewayFailure; detail: string };

interface GatewayRow {
  id: string;
  provider: string;
  environment: string;
  is_enabled: boolean;
  is_default: boolean;
  credentials_encrypted: string | null;
  configuration_encrypted: string | null;
}

/** Arabic copy for the checkout screen; the code stays in `reason` for logs and tests. */
export const COIN_GATEWAY_MESSAGES: Record<CoinGatewayFailure, string> = {
  no_enabled_gateway: 'لا توجد بوابة دفع مفعّلة حاليًا، فشحن الكوينز متوقف مؤقتًا.',
  ambiguous_gateway: 'أكثر من بوابة دفع مفعّلة بدون بوابة افتراضية. حدد البوابة الافتراضية أولًا.',
  unsupported_provider: 'بوابة الدفع المفعّلة لا تدعم شحن الكوينز بشكل منفصل عن اشتراكات المقررات.',
  missing_credentials: 'بوابة الدفع المفعّلة بدون بيانات اعتماد، فلا يمكن بدء الدفع.',
  undecryptable_credentials: 'تعذّر قراءة بيانات اعتماد بوابة الدفع.',
};

export async function resolveCoinGateway(): Promise<CoinGatewayResolution> {
  const { data, error } = await supabaseServer
    .from('payment_gateways')
    .select('id, provider, environment, is_enabled, is_default, credentials_encrypted, configuration_encrypted')
    .eq('environment', 'sandbox')
    .eq('is_enabled', true);

  if (error) {
    return { ok: false, reason: 'no_enabled_gateway', detail: `gateway lookup failed: ${error.message}` };
  }

  const rows = (data ?? []) as GatewayRow[];
  if (rows.length === 0) {
    return { ok: false, reason: 'no_enabled_gateway', detail: 'no enabled sandbox gateway' };
  }

  // Default wins when several are enabled — the same semantics as getDefaultGatewayProvider.
  const defaults = rows.filter((row) => row.is_default === true);
  let chosen: GatewayRow;
  if (defaults.length === 1) {
    chosen = defaults[0];
  } else if (defaults.length > 1) {
    return {
      ok: false,
      reason: 'ambiguous_gateway',
      detail: `${defaults.length} gateways are marked default: ${defaults.map((row) => row.provider).join(', ')}`,
    };
  } else if (rows.length === 1) {
    chosen = rows[0];
  } else {
    return {
      ok: false,
      reason: 'ambiguous_gateway',
      detail: `${rows.length} gateways are enabled and none is marked default: ${rows.map((row) => row.provider).join(', ')}`,
    };
  }

  const adapter = GatewayRegistry.get(chosen.provider as never) as PaymentGateway | undefined;
  if (!adapter) {
    return { ok: false, reason: 'unsupported_provider', detail: `${chosen.provider}: no adapter registered` };
  }
  if (!adapter.capabilities.supportsRedirectCheckout) {
    return {
      ok: false,
      reason: 'unsupported_provider',
      detail: `${chosen.provider}: no hosted checkout page (supportsRedirectCheckout = false)`,
    };
  }
  if (!adapter.capabilities.supportsVerify) {
    return {
      ok: false,
      reason: 'unsupported_provider',
      detail: `${chosen.provider}: no provider read-back (supportsVerify = false), so a coin payment could only be confirmed through the shared course webhook`,
    };
  }
  if (!chosen.credentials_encrypted) {
    return { ok: false, reason: 'missing_credentials', detail: `${chosen.provider}: no credentials stored` };
  }

  let credentials: GatewayCredentials;
  let configuration: GatewayConfiguration | undefined;
  try {
    credentials = JSON.parse(decrypt(chosen.credentials_encrypted)) as GatewayCredentials;
    configuration = chosen.configuration_encrypted
      ? (JSON.parse(decrypt(chosen.configuration_encrypted)) as GatewayConfiguration)
      : undefined;
  } catch (e) {
    return {
      ok: false,
      reason: 'undecryptable_credentials',
      detail: e instanceof Error ? e.message : 'decrypt failed',
    };
  }

  return {
    ok: true,
    gateway: { id: chosen.id, provider: chosen.provider, adapter, credentials, configuration },
  };
}
