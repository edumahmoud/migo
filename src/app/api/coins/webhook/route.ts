import { NextRequest, NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment } from '@/lib/coins/service';

/**
 * POST /api/coins/webhook — the sandbox payment callback.
 *
 * Mirrors what a real provider callback must prove, on a rail of its own:
 *   1. a signature over the provider order reference,
 *   2. the order must exist in coin_orders — a course order id is not payable here,
 *   3. amount and currency must match what the order snapshotted,
 *   4. the credit is idempotent on the order, so a repeated callback credits once.
 * It never touches `orders`, `financial_ledger`, `refunds` or the subscription activation RPC.
 */

interface SandboxPayload {
  provider_order_ref?: string;
  provider_txn_id?: string;
  amount?: number;
  currency?: string;
  status?: string;
}

export async function POST(request: NextRequest) {
  const raw = await request.text();
  let payload: SandboxPayload;
  try { payload = JSON.parse(raw) as SandboxPayload; } catch {
    return NextResponse.json({ success: false, error: 'invalid_body' }, { status: 400 });
  }

  const ref = String(payload.provider_order_ref ?? '');
  const txn = String(payload.provider_txn_id ?? '');
  const signature = request.headers.get('x-coins-signature') ?? '';
  if (!ref || !txn || !signature || !verify(ref, txn, signature)) {
    return NextResponse.json({ success: false, error: 'invalid_signature' }, { status: 401 });
  }

  const { data: orderRow } = await supabaseServer
    .from('coin_orders')
    .select('id, user_id, coins, price_egp, currency, status, provider')
    .eq('provider_order_ref', ref)
    .maybeSingle();

  const order = orderRow as {
    id: string; user_id: string; coins: number; price_egp: number; currency: string; status: string; provider: string;
  } | null;
  if (!order) return NextResponse.json({ success: false, error: 'order_not_found' }, { status: 404 });

  if (payload.status && payload.status !== 'paid') {
    await supabaseServer.from('coin_orders').update({ status: 'failed', updated_at: new Date().toISOString() }).eq('id', order.id);
    return NextResponse.json({ success: true, credited: false, status: 'failed' });
  }

  // Amount and currency are checked against the snapshot, not against the callback's word alone.
  const amount = Number(payload.amount ?? NaN);
  const currency = String(payload.currency ?? '');
  if (!Number.isFinite(amount) || Math.abs(amount - Number(order.price_egp)) > 0.009 || currency !== order.currency) {
    return NextResponse.json({ success: false, error: 'amount_mismatch' }, { status: 409 });
  }

  try {
    const result = await creditFromPayment({ coinOrderId: order.id, providerTxnId: txn });
    return NextResponse.json({ success: true, credited: result.credited, balance: result.balance });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'credit_failed';
    return NextResponse.json({ success: false, error: message }, { status: 409 });
  }
}

function verify(ref: string, txn: string, signature: string): boolean {
  const secret = process.env.COINS_SANDBOX_WEBHOOK_SECRET || '';
  if (!secret) return false;
  const expected = createHmac('sha256', secret).update(`${ref}:${txn}`).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
