import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { settleCoinOrder } from '@/lib/coins/settle';

/**
 * POST /api/coins/settle-pending — the caller's own top-ups, settled from the provider.
 *
 * A gateway that takes the money and answers "pending" a moment later leaves an order waiting,
 * and the daily cron is far too slow for a buyer watching their balance. The coins page calls
 * this when it opens, so a payment that settled after the sheet closed is credited the next time
 * the buyer looks — or the next time they open the app, whichever comes first.
 *
 * Only this caller's orders, only ones at least 20 seconds old (a checkout that is still open must
 * not be raced), at most three per call, and the same rule as everywhere else: the provider is
 * asked, the amount and currency are checked, and the credit is exact-once.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const cutoff = new Date(Date.now() - 20 * 1000).toISOString();
  const { data } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, status, provider, provider_order_ref, provider_payment_ref, gateway_id, price_egp, currency')
    .eq('user_id', auth.user.id)
    .in('status', ['pending', 'awaiting_confirmation'])
    .lt('created_at', cutoff)
    .order('created_at', { ascending: false })
    .limit(3);

  const rows = (data ?? []) as Array<{
    id: string; user_id: string; status: string; provider: string;
    provider_order_ref: string | null; provider_payment_ref: string | null;
    gateway_id: string | null; price_egp: number; currency: string;
  }>;

  let credited = 0;
  let checked = 0;
  for (const row of rows) {
    checked += 1;
    const settlement = await settleCoinOrder(row);
    if (settlement.outcome === 'credited' && settlement.credited) credited += 1;
  }

  return NextResponse.json({ success: true, checked, credited });
}
