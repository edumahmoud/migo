import { supabaseServer } from '@/lib/supabase-server';

/**
 * On-top gateway fees, per order, from order_fees.
 *
 * The ledger records a fee the student pays on top of the price
 * (charge_mode = 'on_top') inside platform_share (v209). For display we move
 * it back out: the "gateway fee" column shows it and the "platform share"
 * column keeps only the commission. Derived at read time — no data changes.
 */

const chunk = <T,>(arr: T[], n: number): T[][] => {
  const o: T[][] = [];
  for (let i = 0; i < arr.length; i += n) o.push(arr.slice(i, i + n));
  return o;
};

/** order_id -> total on-top gateway fee (EGP). Deducted-mode fees are excluded
 *  (those already live in the ledger's gateway_fee column). */
export async function fetchOnTopGatewayFees(orderIds: (string | null)[]): Promise<Map<string, number>> {
  const unique = [...new Set(orderIds.filter((x): x is string => !!x))];
  const out = new Map<string, number>();
  if (!unique.length) return out;

  const { data: gateways } = await supabaseServer.from('payment_gateways').select('provider');
  const providerSet = new Set(((gateways ?? []) as Array<{ provider: string }>).map((g) => g.provider));

  for (const ids of chunk(unique, 200)) {
    const { data: fees } = await supabaseServer
      .from('order_fees')
      .select('order_id, code, calculated_amount, gateway_provider, charge_mode')
      .in('order_id', ids);
    for (const f of (fees ?? []) as Array<{ order_id: string; code: string; calculated_amount: number | string; gateway_provider: string | null; charge_mode: string | null }>) {
      if (f.charge_mode === 'deducted') continue;
      if (!(f.gateway_provider || providerSet.has(f.code))) continue;
      out.set(f.order_id, (out.get(f.order_id) ?? 0) + Number(f.calculated_amount));
    }
  }
  return out;
}

/** Display split for one ledger row: on-top fee moves from platform_share to the gateway-fee column. */
export function splitLedgerRowForDisplay(
  row: { order_id: string | null; gateway_fee_mode?: string | null; platform_share: number | string; gateway_fee: number | string },
  onTopFees: Map<string, number>
): { platform_share: number; gateway_fee: number; on_top_fee: number } {
  const onTop = row.gateway_fee_mode === 'deducted' ? 0 : row.order_id ? onTopFees.get(row.order_id) ?? 0 : 0;
  return {
    platform_share: Number((Number(row.platform_share) - onTop).toFixed(2)),
    gateway_fee: Number((Number(row.gateway_fee) + onTop).toFixed(2)),
    on_top_fee: onTop,
  };
}
