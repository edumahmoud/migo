import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * Admin: the coin top-up queue — the manual exception path.
 * Automatic top-ups are credited by the webhook; this list is what a human looks at when a
 * payment went wrong (paid but not credited, or a transfer that never reached the gateway).
 *
 * The gateway's transaction id and the fee it actually charged travel with each row: the first is
 * what makes an order non-cancellable, the second is what the coin revenue is netted by.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, coins, price_egp, currency, provider, provider_order_ref, provider_txn_id, status, note, created_at, paid_at, credited_at, gateway_fee, gateway_fee_vat, gateway_fee_source')
    .order('created_at', { ascending: false })
    .limit(200);

  const rows = (data ?? []) as Array<{ user_id: string } & Record<string, unknown>>;
  const userIds = Array.from(new Set(rows.map((r) => r.user_id)));
  const usersRes = userIds.length
    ? await supabaseServer.from('users').select('id, name, email, role').in('id', userIds)
    : { data: [] as Array<{ id: string; name: string | null; email: string | null; role: string }> };
  const byId = new Map((usersRes.data ?? []).map((u) => [u.id, u]));

  return NextResponse.json({
    success: true,
    orders: rows.map((r) => ({ ...r, user: byId.get(r.user_id) ?? null })),
  });
}
