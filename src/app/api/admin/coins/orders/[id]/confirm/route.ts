import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment } from '@/lib/coins/service';

/**
 * POST /api/admin/coins/orders/[id]/confirm — the human confirmation of a payment that the
 * automatic path could not settle. Same credit function as the webhook, so it is exact-once:
 * confirming twice cannot add coins twice.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  let body: { action?: string; note?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* empty is fine */ }
  const action = String(body.action ?? 'confirm');
  const note = String(body.note ?? '').trim().slice(0, 500);

  const { data: orderRow } = await supabaseServer
    .from('coin_orders')
    .select('id, status, user_id, coins')
    .eq('id', id)
    .maybeSingle();
  const order = orderRow as { id: string; status: string; user_id: string; coins: number } | null;
  if (!order) return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });

  if (action === 'reject') {
    if (note.length < 3) return NextResponse.json({ success: false, error: 'سبب الرفض مطلوب' }, { status: 400 });
    await supabaseServer.from('coin_orders').update({ status: 'cancelled', note, updated_at: new Date().toISOString() }).eq('id', id);
    return NextResponse.json({ success: true, status: 'cancelled' });
  }

  try {
    const result = await creditFromPayment({ coinOrderId: id, providerTxnId: `admin:${auth.user.id}` });
    if (note) await supabaseServer.from('coin_orders').update({ note, updated_at: new Date().toISOString() }).eq('id', id);
    return NextResponse.json({ success: true, credited: result.credited, balance: result.balance });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'credit_failed' }, { status: 409 });
  }
}
