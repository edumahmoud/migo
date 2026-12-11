import { supabaseServer } from '@/lib/supabase-server';
import { displayGatewayReference } from '@/lib/payment/display-reference';

/**
 * Transaction number for a receipt: the real Paymob transaction id (numeric head of
 * "<txId>:<orderId>") from the paid payment row, else from the ledger row, else the internal
 * reference (manual/forced payments have no gateway transaction), else '-'.
 */
export async function resolveTransactionCode(
  orderId: string | null | undefined,
  ledgerPaymentId?: string | null,
  fallbackRef?: string | null,
): Promise<string> {
  const candidates: string[] = [];
  if (orderId) {
    const { data } = await supabaseServer
      .from('payments')
      .select('provider_payment_id')
      .eq('order_id', orderId)
      .eq('status', 'paid')
      .order('created_at', { ascending: false });
    for (const r of (data ?? []) as Array<{ provider_payment_id: string | null }>) {
      if (r.provider_payment_id) candidates.push(r.provider_payment_id.trim());
    }
  }
  if (ledgerPaymentId) candidates.push(ledgerPaymentId.trim());
  // Only a real gateway reference is printed. Our own ids (order_…, internal:…,
  // timefallback_…) would look like a transaction number to whoever reads it.
  for (const c of candidates) {
    const shown = displayGatewayReference(c);
    if (shown) return shown;
  }
  return displayGatewayReference(fallbackRef) ?? '-';
}
