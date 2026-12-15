import { NextRequest, NextResponse } from 'next/server';
import { randomUUID, createHmac } from 'crypto';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * POST /api/coins/checkout — start a Coins top-up.
 *
 * Sandbox only: no gateway is called and no card is touched. The order is written with its own
 * row in coin_orders (never in `orders`), price and coins snapshotted from the package, and the
 * returned checkout URL points at the sandbox confirmation page. A real provider would replace
 * exactly this one call, leaving the rest of the rail unchanged.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { packageId?: string } = {};
  try { body = (await request.json()) as { packageId?: string }; } catch { /* empty body is fine */ }
  if (!body.packageId) return NextResponse.json({ success: false, error: 'الباقة مطلوبة' }, { status: 400 });

  const { data: pkg } = await supabaseServer
    .from('coin_packages')
    .select('id, name, coins, price_egp, currency, is_active, audience')
    .eq('id', body.packageId)
    .maybeSingle();

  const row = pkg as { id: string; name: string; coins: number; price_egp: number; currency: string; is_active: boolean; audience: string } | null;
  if (!row || !row.is_active) return NextResponse.json({ success: false, error: 'الباقة غير متاحة' }, { status: 404 });

  const providerOrderRef = `coin_${randomUUID()}`;
  const { data: inserted, error } = await supabaseServer
    .from('coin_orders')
    .insert({
      user_id: auth.user.id,
      package_id: row.id,
      coins: row.coins,
      price_egp: row.price_egp,
      currency: row.currency,
      provider: 'sandbox',
      provider_order_ref: providerOrderRef,
      status: 'pending',
      checkout_url: `/coins/sandbox-pay?ref=${providerOrderRef}`,
    })
    .select('id, checkout_url, price_egp, currency, coins')
    .single();

  if (error || !inserted) {
    return NextResponse.json({ success: false, error: 'تعذّر إنشاء طلب الشحن' }, { status: 500 });
  }

  const order = inserted as { id: string; checkout_url: string; price_egp: number; currency: string; coins: number };
  // The sandbox confirmation link carries a signature the webhook verifies, so the flow exercises
  // the same "verified callback, exact once" path a real provider would take.
  const signature = signSandbox(providerOrderRef);
  return NextResponse.json({
    success: true,
    order: {
      id: order.id,
      coins: Number(order.coins),
      amount: Number(order.price_egp),
      currency: order.currency,
      status: 'pending',
      checkout_url: `${order.checkout_url}&sig=${signature}`,
    },
  });
}

export function signSandbox(providerOrderRef: string): string {
  const secret = process.env.COINS_SANDBOX_WEBHOOK_SECRET || '';
  return createHmac('sha256', secret).update(providerOrderRef).digest('hex');
}
