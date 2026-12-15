import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment } from '@/lib/coins/service';

/**
 * POST /api/coins/sandbox-pay — the sandbox "payment" page's confirm button.
 *
 * Test-only: it exists so the top-up flow can be exercised end to end without a gateway and
 * without a real charge. It verifies the signature the checkout issued, refuses anything else,
 * and credits through the same exact-once function the webhook uses. It is inert unless
 * COINS_SANDBOX_PAY=true, so it cannot be used on a live deployment.
 */
export async function POST(request: NextRequest) {
  if (process.env.COINS_SANDBOX_PAY !== 'true') {
    return NextResponse.json({ success: false, error: 'not_available' }, { status: 404 });
  }
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { ref?: string; sig?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* handled below */ }
  const ref = String(body.ref ?? '');
  const sig = String(body.sig ?? '');
  const secret = process.env.COINS_SANDBOX_WEBHOOK_SECRET || '';
  if (!ref || !sig || !secret) return NextResponse.json({ success: false, error: 'invalid_request' }, { status: 400 });

  const expected = createHmac('sha256', secret).update(ref).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(sig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return NextResponse.json({ success: false, error: 'invalid_signature' }, { status: 401 });
  }

  const { data: orderRow } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, status')
    .eq('provider_order_ref', ref)
    .maybeSingle();
  const order = orderRow as { id: string; user_id: string; status: string } | null;
  if (!order) return NextResponse.json({ success: false, error: 'order_not_found' }, { status: 404 });
  if (order.user_id !== auth.user.id) return NextResponse.json({ success: false, error: 'not_your_order' }, { status: 403 });

  try {
    const result = await creditFromPayment({ coinOrderId: order.id, providerTxnId: `sandbox:${ref}` });
    return NextResponse.json({ success: true, credited: result.credited, balance: result.balance });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'credit_failed' }, { status: 409 });
  }
}
