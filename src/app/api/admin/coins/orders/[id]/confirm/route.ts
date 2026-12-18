import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { creditFromPayment } from '@/lib/coins/service';
import { lookupCoinOrderPayment } from '@/lib/coins/provider';

/**
 * POST /api/admin/coins/orders/[id]/confirm — the human confirmation of a payment that the
 * automatic path could not settle. Same credit function as the webhook, so it is exact-once:
 * confirming twice cannot add coins twice.
 *
 * Rejecting is guarded, because it is not reversible: `cancelled` is a status no automatic path
 * settles, and the credit function refuses it. So an order that carries payment evidence — the
 * gateway's transaction id, a paid timestamp, or a gateway that answers "paid" right now — is not
 * cancellable. A paid top-up is delivered or refunded; it is never cancelled into thin air. That
 * is exactly how order 8a831f78 (Kashier TX-5565791887, 2026-12-15) was lost: a paid top-up was
 * rejected in this queue and could never be delivered afterwards.
 */
export async function POST(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  let body: { action?: string; note?: string; payment_reference?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* empty is fine */ }
  const action = String(body.action ?? 'confirm');
  const note = String(body.note ?? '').trim().slice(0, 500);
  // Evidence that money actually arrived: a gateway/transfer reference typed by the admin.
  const paymentReference = String(body.payment_reference ?? '').trim().slice(0, 120);

  const { data: orderRow } = await supabaseServer
    .from('coin_orders')
    .select('id, status, user_id, coins, provider, provider_txn_id, provider_order_ref, gateway_id, paid_at')
    .eq('id', id)
    .maybeSingle();
  const order = orderRow as {
    id: string; status: string; user_id: string; coins: number; provider: string;
    provider_txn_id: string | null; provider_order_ref: string | null; gateway_id: string | null; paid_at: string | null;
  } | null;
  if (!order) return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });

  if (action === 'reject') {
    if (note.length < 3) return NextResponse.json({ success: false, error: 'سبب الرفض مطلوب' }, { status: 400 });

    // 1. Payment evidence already on the order.
    if (order.provider_txn_id || order.paid_at) {
      return NextResponse.json(
        {
          success: false,
          code: 'PAYMENT_EXISTS',
          error: 'هذا الطلب عليه دفع مسجّل، فلا يمكن إلغاؤه. استخدم «تحقق من البوابة» لتسليم الكوينز، أو ردّ المبلغ من البوابة.',
          provider_txn_id: order.provider_txn_id,
        },
        { status: 409 },
      );
    }

    // 2. No stamp, but the gateway may still have the money. Ask it before cancelling: an order the
    //    buyer paid for must not be cancelled because our own write never landed.
    if (order.provider !== 'sandbox' && order.provider !== 'manual' && order.provider_order_ref) {
      const lookup = await lookupCoinOrderPayment({
        provider: order.provider,
        providerOrderReference: order.provider_order_ref,
        gatewayId: order.gateway_id,
      });
      if (lookup.kind === 'paid') {
        return NextResponse.json(
          {
            success: false,
            code: 'PAYMENT_EXISTS',
            error: `البوابة تؤكد دفع هذا الطلب (${lookup.transactionId})، فلا يمكن إلغاؤه. استخدم «تحقق من البوابة» لتسليم الكوينز.`,
            provider_txn_id: lookup.transactionId,
          },
          { status: 409 },
        );
      }
      if (lookup.kind === 'unknown') {
        // Not "no payment": we simply could not ask. Cancelling on that answer is how money gets lost.
        return NextResponse.json(
          {
            success: false,
            code: 'GATEWAY_UNREACHABLE',
            error: 'تعذّر التأكد من البوابة الآن، فلم يُلغَ الطلب. حاول بعد قليل.',
            reason: lookup.reason,
          },
          { status: 503 },
        );
      }
    }

    await supabaseServer.from('coin_orders').update({ status: 'cancelled', note, updated_at: new Date().toISOString() }).eq('id', id);
    return NextResponse.json({ success: true, status: 'cancelled' });
  }

  // A purchase credit is only minted from a payment that exists. An order still waiting for money
  // cannot be "confirmed" into coins — that is what the grants path is for, and it is recorded as
  // a grant, not as a purchase.
  if (order.status !== 'awaiting_confirmation' && order.status !== 'paid') {
    return NextResponse.json(
      {
        success: false,
        error: 'لا يمكن شحن طلب لم يصل دفعُه. استخدم المنح المباشر لو الحالة منحة إدارية.',
        code: 'PAYMENT_NOT_VERIFIED',
        status: order.status,
      },
      { status: 409 },
    );
  }
  // A gateway-backed order is credited only from the provider's own verification. An admin typing
  // a reference is evidence for a manual transfer, never a substitute for the provider's answer.
  if (order.provider !== 'sandbox' && order.provider !== 'manual' && !order.provider_txn_id) {
    return NextResponse.json(
      {
        success: false,
        error: 'هذا الطلب عبر بوابة دفع. التأكيد يتم من تحقق البوابة وليس بمرجع يدوي.',
        code: 'PROVIDER_VERIFICATION_REQUIRED',
        provider: order.provider,
      },
      { status: 409 },
    );
  }
  if (paymentReference.length < 3) {
    return NextResponse.json({ success: false, error: 'مرجع الدفع مطلوب لتأكيد الشحن', code: 'REFERENCE_REQUIRED' }, { status: 400 });
  }

  try {
    const result = await creditFromPayment({ coinOrderId: id, providerTxnId: paymentReference });
    await supabaseServer
      .from('coin_orders')
      .update({ note: note || null, provider_txn_id: paymentReference, updated_at: new Date().toISOString() })
      .eq('id', id);
    return NextResponse.json({ success: true, credited: result.credited, balance: result.balance });
  } catch (error) {
    return NextResponse.json({ success: false, error: error instanceof Error ? error.message : 'credit_failed' }, { status: 409 });
  }
}
