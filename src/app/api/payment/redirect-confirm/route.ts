import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import '@/lib/payment/providers/all';
import { GatewayRegistry } from '@/lib/payment';
import { gatewayForOrder, providerRedirectOrderRef, verifyProviderRedirect } from '@/lib/payment/provider-bridge';
import { logPaymentEvent } from '@/lib/payment/logger';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { triggerReceiptSweep } from '@/lib/email/receipts';
import { activationFeeParams, orderMinorUnits } from '@/lib/finance/activation-fee';

/**
 * POST /api/payment/redirect-confirm   (no login required)
 *
 * Safety net for the return trip from a redirect gateway. When the student pays from the app,
 * the gateway page can open in the phone's browser, which has no session; the signed redirect
 * then lands there and the session-based verify-after-redirect call cannot run.
 *
 * Trust comes ONLY from the gateway's own signature on the redirect params (the adapter checks
 * it): a valid signature + success=true + matching provider order id, amount and currency.
 * Nothing in the unsigned params (payment_callback, merchant_order_id) is trusted.
 * Activation goes through the same atomic, idempotent RPC the webhook uses.
 *
 * Which provider signed it comes from the query string, and everything provider-specific is
 * the adapter's job — a new gateway needs no change here.
 *
 * Body: { urlParams: Record<string,string> }
 */
export async function POST(request: NextRequest) {
  const rl = await checkRateLimitDistributed(request, { maxRequests: 30, windowMs: 10 * 60_000, scope: 'payment-redirect-confirm' });
  if (!rl.allowed) return NextResponse.json({ ok: false, error: 'too_many_requests' }, { status: 429 });

  triggerReceiptSweep();
  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const raw = (body && typeof body === 'object' ? (body as { urlParams?: unknown }).urlParams : null) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400 });

  const p: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && v.length <= 500 && Object.keys(p).length < 60) p[k] = v;
  }

  // Which provider signed this redirect: ?provider= when the gateway puts it on
  // its return URL, otherwise the adapter that recognises these params.
  let provider = (request.nextUrl.searchParams.get('provider') ?? '').trim();
  if (provider && !GatewayRegistry.has(provider)) provider = '';
  if (!provider) {
    provider = GatewayRegistry.listProviders().find((candidate) => providerRedirectOrderRef(candidate, p) !== null) ?? '';
  }
  // The provider's order reference is only a lookup key here — trust comes from
  // the signature checked below.
  const providerOrderRef = provider ? providerRedirectOrderRef(provider, p) : null;
  if (!provider || !providerOrderRef) {
    // A return that carries something to confirm but no order reference: the
    // gateway sent the student back, yet nothing here can be bound to an order.
    // Say "still confirming" rather than claiming a failure — or a success.
    const looksLikeReturn = Boolean(
      p.signature || p.hmac || p.paymentStatus || p.payment_callback === 'success',
    );
    if (looksLikeReturn) return NextResponse.json({ ok: true, status: 'pending', unbound: true });
    return NextResponse.json({ ok: false, error: 'missing_params' }, { status: 400 });
  }

  // The order the gateway created is stored on orders.provider_order_ref.
  const { data: order } = await supabaseServer
    .from('orders')
    .select('id, status, amount, grand_total, currency, gateway_id, checkout_session_id')
    .eq('provider_order_ref', providerOrderRef)
    .maybeSingle();
  if (!order) return NextResponse.json({ ok: true, status: 'unknown_order' });
  if (order.status === 'paid') return NextResponse.json({ ok: true, status: 'already_paid' });
  if (order.status !== 'pending') return NextResponse.json({ ok: true, status: order.status });

  // Verify the signature with the secret of the gateway that created the payment.
  let resolved;
  try {
    resolved = await gatewayForOrder(order);
  } catch {
    return NextResponse.json({ ok: false, error: 'gateway_unavailable' }, { status: 503 });
  }
  if (resolved.gateway.provider !== provider) {
    return NextResponse.json({ ok: false, error: 'invalid_signature' }, { status: 403 });
  }
  const verified = await verifyProviderRedirect(resolved, p).catch(() => null);
  if (!verified) {
    // This gateway does not return the student with a signed redirect.
    return NextResponse.json({ ok: false, error: 'unsupported_provider' }, { status: 400 });
  }
  if (!verified.valid) {
    logPaymentEvent({ level: 'warn', operation: 'verifyPayment', provider, orderId: order.id, success: false, errorCode: 'HMAC_INVALID', message: 'redirect-confirm rejected: invalid signature' });
    return NextResponse.json({ ok: false, error: 'invalid_signature' }, { status: 403 });
  }
  if (!verified.successful) {
    return NextResponse.json({ ok: true, status: 'not_successful' });
  }
  const txId = verified.transactionRef;

  // Orders to activate: the one found, plus its checkout-session siblings still pending.
  let orders = [order];
  if (order.checkout_session_id) {
    const { data: siblings } = await supabaseServer
      .from('orders')
      .select('id, status, amount, grand_total, currency, gateway_id, checkout_session_id')
      .eq('checkout_session_id', order.checkout_session_id)
      .eq('status', 'pending');
    if (siblings && siblings.length > 0) orders = siblings;
  }
  const expected = orders.reduce((s, o) => s + Number(o.grand_total ?? o.amount), 0);
  const paid = verified.amountCents / 100;
  const paidCurrency = verified.currency;
  if (!Number.isFinite(paid) || Math.abs(paid - expected) > 0.01 || (paidCurrency && orders.some((o) => o.currency !== paidCurrency))) {
    logPaymentEvent({ level: 'error', operation: 'verifyPayment', provider, orderId: order.id, success: false, errorCode: 'AMOUNT_MISMATCH', message: `Expected ${expected} got ${paid}` });
    return NextResponse.json({ ok: true, status: 'amount_mismatch' });
  }

  let activated = 0;
  const siblingAmounts = orderMinorUnits(orders.map((s) => ({ id: s.id, amount: Number(s.grand_total ?? s.amount) })));
  for (const o of orders) {
    // v299: post the fee Kashier actually charged, split across the session's orders.
    const feeParams = await activationFeeParams({
      gatewayId: o.gateway_id,
      transactionId: orders.length > 1 ? `${txId}:${o.id}` : txId,
      currency: o.currency,
      orderId: o.id,
      siblings: siblingAmounts ?? [],
    });
    const { data: res, error } = await supabaseServer.rpc('activate_subscription_after_payment', {
      ...feeParams,
      p_order_id: o.id,
      p_provider_payment_id: orders.length > 1 ? `${txId}:${o.id}` : txId,
      p_amount: Number(o.grand_total ?? o.amount),
      p_currency: o.currency,
      p_status: 'paid',
      p_raw_payload: { redirect_confirm: true, provider, provider_order_ref: providerOrderRef },
      p_confirmed_by: null,
    });
    const r = (res as { success?: boolean } | null) ?? {};
    if (!error && r.success === true) activated++;
    else logPaymentEvent({ level: 'error', operation: 'verifyPayment', provider, orderId: o.id, success: false, errorCode: 'RPC_ERROR', message: error?.message ?? 'rpc returned success=false' });
  }
  logPaymentEvent({ level: 'info', operation: 'verifyPayment', provider, orderId: order.id, success: true, message: `redirect-confirm activated ${activated}/${orders.length}` });
  return NextResponse.json({ ok: true, status: activated > 0 ? 'activated' : 'not_activated', activated });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
