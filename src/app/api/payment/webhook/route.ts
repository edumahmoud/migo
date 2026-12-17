import { stripAttemptSuffix } from '@/lib/payment/providers/paymob/reference';
import { webhookEventIdentity } from '@/lib/payment/webhook-event-key';
import { NextRequest, NextResponse, after } from 'next/server';
import { randomUUID } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { recordPaymentAnomaly } from '@/lib/payment/anomalies';
import { paymobFeeFromPayload } from '@/lib/finance/gateway-fee-actuals';

// Import the payment core (this also registers the Paymob adapter)
import '@/lib/payment/providers/all';
import { PaymentService, isPaymentError } from '@/lib/payment';
import { PaymentErrorCode } from '@/lib/payment/errors';
import { logPaymentEvent } from '@/lib/payment/logger';
import { triggerReceiptSweep } from '@/lib/email/receipts';
import { creditCoinOrderFromVerifiedWebhook, loadCoinOrder } from '@/lib/coins/settle';
import { activationFeeParams, orderMinorUnits } from '@/lib/finance/activation-fee';

/**
 * POST /api/payment/webhook?provider=paymob&gateway_id={gatewayId}
 *
 * Unified webhook endpoint for ALL payment gateway callbacks.
 *
 * Gateway resolution priority (3-tier):
 *   1. gateway_id from URL (highest — from notification_url set by adapter)
 *   2. orders.gateway_id (gateway snapshot — from DB, saved at payment creation)
 *   3. Default Gateway (last resort only — when neither 1 nor 2 exist)
 *
 * This ensures that changing the Default Gateway after a payment is created
 * does NOT affect the webhook for that payment — it uses the original gateway.
 *
 * Flow:
 *   1. Read provider + gateway_id from query params.
 *   2. If gateway_id in URL → use it (Priority 1).
 *   3. If NOT → extract order reference from raw body → look up order →
 *      use orders.gateway_id (Priority 2).
 *   4. If neither → PaymentService falls back to Default Gateway (Priority 3).
 *   5. Call PaymentService.handleWebhook(rawBody, headers, resolvedGatewayId)
 *      → adapter verifies HMAC + parses callback.
 *   6. Validate: order exists, amount matches, currency matches.
 *   7. If status='paid' → call activate_subscription_after_payment RPC.
 *   8. If status='failed' → update order status to 'failed'.
 *
 * Security:
 *   - HMAC verification happens inside the adapter (gateway-specific).
 *   - No retry on HMAC failure — the gateway is determined BEFORE the
 *     handleWebhook call, not after.
 *   - The webhook route does NOT trust the frontend/redirect.
 */

// ─── Order row shape (used in multiple places) ───
interface OrderRow {
  id: string;
  student_id: string;
  subject_id: string;
  amount: number;
  base_amount: number | null;
  fees_total: number | null;
  grand_total: number | null;
  currency: string;
  status: string;
  gateway_id: string | null;
  // v118: needed for the session-expansion path (when a single order
  // is part of a multi-subject checkout session, we need to know the
  // session_id to fetch + activate all the session's sibling orders).
  checkout_session_id?: string | null;
}

/**
 * Extract the order reference (internal order UUID) from a raw callback body.
 *
 * This is GENERIC — tries common field paths used by payment providers.
 * Not tied to Paymob's specific callback format:
 *   - payload.special_reference (some providers put it at top level)
 *   - payload.obj.special_reference (Paymob transaction callback)
 *   - payload.obj.order.special_reference (nested under order)
 *   - payload.obj.order.id (if it looks like a UUID)
 *   - payload.obj.merchant_order_id (alternative field name)
 *
 * If extraction fails → returns null → webhook falls back to Default Gateway.
 */
const ORDER_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function extractOrderReferenceFromCallback(rawBody: string): string | null {
  try {
    const payload = JSON.parse(rawBody);
    const obj = (payload.obj || payload) as Record<string, unknown>;

    // Kashier: { event, data: { merchantOrderId, orderReference, ... } }.
    // merchantOrderId is the value we sent as `order` — our order UUID.
    const kashierData = (payload as Record<string, unknown>).data;
    if (kashierData && typeof kashierData === 'object') {
      const d = kashierData as Record<string, unknown>;
      for (const candidate of [d.merchantOrderId, d.orderReference]) {
        if (typeof candidate === 'string' && ORDER_UUID_RE.test(candidate)) {
          return candidate;
        }
      }
    }

    // Try special_reference at top level
    if (typeof obj.special_reference === 'string' && obj.special_reference.length > 10) {
      return stripAttemptSuffix(obj.special_reference);
    }

    // Try nested order.special_reference, order.merchant_order_id, or order.id
    const order = obj.order;
    if (order && typeof order === 'object') {
      const orderObj = order as Record<string, unknown>;
      // Intention API: order.special_reference
      if (typeof orderObj.special_reference === 'string' && orderObj.special_reference.length > 10) {
        return stripAttemptSuffix(orderObj.special_reference);
      }
      // Accept API: order.merchant_order_id (our internal UUID)
      if (typeof orderObj.merchant_order_id === 'string' && orderObj.merchant_order_id.length > 10) {
        return orderObj.merchant_order_id;
      }
      // Fallback: order.id (if it looks like a UUID — not Paymob's numeric ID)
      if (typeof orderObj.id === 'string' && orderObj.id.length > 30) {
        return orderObj.id;
      }
    }

    // Try merchant_order_id
    if (typeof obj.merchant_order_id === 'string' && obj.merchant_order_id.length > 10) {
      return obj.merchant_order_id;
    }

    return null;
  } catch {
    // Not valid JSON or unexpected structure
    return null;
  }
}

export async function POST(request: NextRequest) {
  const startTime = Date.now();

  // 1. Read provider + gateway_id from query params
  const provider = request.nextUrl.searchParams.get('provider');
  const gatewayIdFromUrl = request.nextUrl.searchParams.get('gateway_id');
  // Paymob sends the transaction-callback HMAC as a URL query parameter
  // (?hmac=...), NOT in the JSON body — capture it so the adapter can
  // verify the signature (previously the body-only lookup always failed
  // with "Callback missing hmac field" and every callback was rejected).
  const hmacFromUrl = request.nextUrl.searchParams.get('hmac');

  // ── Top-level diagnostic log ──
  // P2-17+P2-18 FIX: Replace console.error with logPaymentEvent (sanitized,
  // no PII). Previously this used console.error which polluted production
  // error monitoring + logged raw URL/headers that could leak webhook
  // structure + PII.
  logPaymentEvent({
    level: 'info',
    operation: 'handleWebhook',
    provider: provider || undefined,
    success: true,
    message: `Webhook received — provider=${provider} gateway=${gatewayIdFromUrl || 'default'}`,
  });

  if (!gatewayIdFromUrl && !provider) {
    // Can't identify the caller — reject
    logPaymentEvent({
      level: 'warn',
      operation: 'handleWebhook',
      success: false,
      errorCode: 'MISSING_PROVIDER',
      message: 'Webhook rejected — missing provider or gateway_id',
    });
    return NextResponse.json(
      { success: false, error: API_ERRORS.MISSING_PROVIDER_PARAM, code: 'MISSING_PROVIDER_PARAM' },
      { status: 400 },
    );
  }

  // 2. Read the raw body (for HMAC verification + order reference extraction)
  const rawBody = await request.text();
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key] = value;
  });

  // 3. Determine which gateway to use — 3-tier resolution:
  //    Priority 1: gateway_id from URL
  //    Priority 2: orders.gateway_id (gateway snapshot from DB)
  //    Priority 3: Default Gateway (last resort — PaymentService handles this)
  let resolvedGatewayId: string | undefined = gatewayIdFromUrl || undefined;

  // If no gateway_id from URL → try to find it from the order
  let preResolvedOrder: OrderRow | null = null;

  if (!resolvedGatewayId) {
    // Priority 2: extract order reference from raw body → look up order →
    // use its saved gateway_id. This is the gateway snapshot.
    const orderRef = extractOrderReferenceFromCallback(rawBody);
    if (orderRef) {
      const { data: order } = await supabaseServer
        .from('orders')
        // v118: include checkout_session_id for the session-expansion path
        .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id')
        .eq('id', orderRef)
        .maybeSingle();

      if (order) {
        preResolvedOrder = order as OrderRow;
        if (preResolvedOrder.gateway_id) {
          // Use the order's saved gateway_id — this ensures the webhook
          // uses the SAME gateway that created the payment, even if the
          // default changed since then.
          resolvedGatewayId = preResolvedOrder.gateway_id;

          logPaymentEvent({
            level: 'info',
            operation: 'handleWebhook',
            provider: provider || undefined,
            orderId: preResolvedOrder.id,
            success: true,
            message: `Gateway resolved from orders.gateway_id (snapshot): ${resolvedGatewayId}`,
          });
        }
        // If orders.gateway_id is null → resolvedGatewayId stays undefined
        // → PaymentService will use the default gateway (Priority 3, last resort)
      }
    }
  }

  // 3b. The provider named in the URL decides which adapter verifies the
  // delivery when the order could not be resolved (a payload shape we do not
  // parse yet, or an order created before the gateway existed). Falling back to
  // the *default* gateway here meant a Kashier delivery was verified with the
  // Paymob secret and rejected as "missing hmac".
  if (!resolvedGatewayId && provider) {
    const { data: providerGateway } = await supabaseServer
      .from('payment_gateways')
      .select('id')
      .eq('provider', provider)
      .eq('is_enabled', true)
      .order('is_default', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (providerGateway) {
      resolvedGatewayId = (providerGateway as { id: string }).id;
      logPaymentEvent({
        level: 'info',
        operation: 'handleWebhook',
        provider,
        success: true,
        message: `Gateway resolved from the URL provider (${provider}): ${resolvedGatewayId}`,
      });
    }
  }

  // 4. Call PaymentService.handleWebhook → adapter verifies HMAC + parses
  //    PaymentService.resolveAdapter() handles:
  //      - resolvedGatewayId set → resolveGatewayById() (Priority 1 or 2)
  //      - resolvedGatewayId undefined → resolveDefaultGateway() (Priority 3)
  let webhookResult;
  try {
    logPaymentEvent({
      level: 'info',
      operation: 'handleWebhook',
      provider: provider || undefined,
      success: true,
      message: `Calling PaymentService.handleWebhook — resolvedGatewayId=${resolvedGatewayId}, rawBodyLength=${rawBody.length}`,
    });
    webhookResult = await PaymentService.handleWebhook(
      { rawBody, headers, metadata: hmacFromUrl ? { hmac: hmacFromUrl } : {} },
      resolvedGatewayId,
    );
    // P2-17 FIX: replaced console.error with logPaymentEvent
    logPaymentEvent({
      level: 'info',
      operation: 'handleWebhook',
      provider: provider || undefined,
      orderId: webhookResult.orderId,
      success: true,
      message: `HMAC verified — orderId=${webhookResult.orderId} status=${webhookResult.status}`,
    });
  } catch (err) {
    // HMAC failure, gateway not found, gateway disabled, etc.
    // P2-17 FIX: replaced console.error with logPaymentEvent
    logPaymentEvent({
      level: 'error',
      operation: 'handleWebhook',
      provider: provider || undefined,
      orderId: preResolvedOrder?.id,
      success: false,
      errorCode: isPaymentError(err) ? err.code : 'UNKNOWN',
      message: err instanceof Error ? err.message : 'unknown error',
      durationMs: Date.now() - startTime,
    });

    // v126: HMAC verification failures were previously swallowed with a
    // silent 200 — Paymob never retries and nobody noticed, so paid
    // orders could sit pending forever when the stored HMAC secret
    // drifts from the Paymob dashboard. Alert the admins (best-effort,
    // non-blocking) while STILL returning 200 to avoid retry storms.
    if (isPaymentError(err) && err.code === PaymentErrorCode.WebhookVerificationFailed) {
      try {
        const { data: adminUsers } = await supabaseServer
          .from('users')
          .select('id')
          .in('role', ['admin', 'superadmin'])
          .eq('account_status', 'active')
          .limit(10);
        const { notifyUsers } = await import('@/lib/notifications-service');
        const adminIds = (adminUsers ?? []).map((u: { id: string }) => u.id);
        if (adminIds.length > 0) {
          notifyUsers(
            adminIds,
            'system',
            'تنبيه: فشل التحقق من توقيع webhook الدفع',
            `رفضت المنصة رد Paymob لأن توقيع HMAC غير مطابق — راجع سر HMAC في إعدادات بوابة الدفع مقابل لوحة Paymob. الطلبات المدفوعة قد تبقى معلقة حتى يُصحح. مزوّد: ${provider || 'غير معروف'}`,
            '/admin/payment-gateways',
          ).catch((notifyErr) => {
            console.warn('[webhook] notifyUsers failed (non-fatal):', notifyErr?.message || notifyErr);
          });
        }
      } catch (notifyLookupErr) {
        console.warn('[webhook] admin lookup failed (non-fatal):', notifyLookupErr);
      }
    }

    // Return 200 to prevent retries on verification failure
    return NextResponse.json({ ok: true, ignored: 'verification_failed' });
  }

  // 4a. Idempotency, after the HMAC check and before any money code.
  // One row per gateway transaction: a retried callback hits the unique index and
  // is answered here, so a duplicate can never reach the order, the ledger or the
  // refunds — even if the guards below were to change. It sits after HMAC on
  // purpose: an unauthenticated caller must not be able to burn a key.
  const eventIdentity = webhookEventIdentity(rawBody, provider ?? resolvedGatewayId ?? null);

  // Paymob reports the fee and its VAT inside the transaction it just posted, so the
  // activation can post the real number without a second call. When the callback has
  // no fee fields this is null and the inquiry endpoint answers instead.
  let providerFee: ReturnType<typeof paymobFeeFromPayload> = null;
  if ((provider ?? '').toLowerCase() === 'paymob') {
    try {
      providerFee = paymobFeeFromPayload(JSON.parse(rawBody) as Record<string, unknown>);
    } catch {
      providerFee = null;
    }
  }
  const providerKey = (provider ?? resolvedGatewayId ?? 'unknown').toLowerCase();
  const verifiedTxn = (webhookResult.providerTransactionId ?? '').trim();
  const eventKey = verifiedTxn ? `${providerKey}:tx:${verifiedTxn}` : eventIdentity.key;
  let eventRecorded = false;
  {
    const { error: eventErr } = await supabaseServer.from('payment_webhook_events').insert({
      provider: providerKey,
      event_key: eventKey,
      kind: eventIdentity.kind,
      provider_transaction_id: verifiedTxn || eventIdentity.transactionId,
      order_id: webhookResult.orderId ?? null,
      payload_hash: eventIdentity.payloadHash,
    });
    if (eventErr) {
      if ((eventErr as { code?: string }).code === '23505') {
        logPaymentEvent({
          level: 'info',
          operation: 'handleWebhook',
          provider: provider || undefined,
          orderId: webhookResult.orderId,
          success: true,
          message: `Duplicate callback ignored — eventKey=${eventKey}`,
        });
        return NextResponse.json({ ok: true, duplicate: true });
      }
      // Missing table or a transient write error must never block a payment: the
      // downstream guards still hold, so log it and carry on.
      logPaymentEvent({
        level: 'warn',
        operation: 'handleWebhook',
        provider: provider || undefined,
        success: false,
        errorCode: 'EVENT_LOG_FAILED',
        message: `Webhook event log unavailable — ${eventErr.message}`,
      });
    } else {
      eventRecorded = true;
    }
  }
  // A row that never gets marked processed is allowed through again, so a crash
  // in the middle of this callback cannot swallow a real payment.
  const markEventProcessed = (outcome: string) => {
    if (!eventRecorded) return;
    const write = async () => {
      const { error } = await supabaseServer
        .from('payment_webhook_events')
        .update({ processed_at: new Date().toISOString(), outcome })
        .eq('provider', providerKey)
        .eq('event_key', eventKey);
      if (error) console.warn('[webhook] event mark failed (non-fatal):', error.message);
    };
    try {
      after(write);
    } catch {
      // No request scope (tests, scripts): write it now instead of losing the mark.
      void write().catch(() => {});
    }
  };

  // Receipt emails (purchase / refund), sent after the response; a no-op unless mail is configured.
  if (webhookResult.status === 'paid' || webhookResult.status === 'refunded') triggerReceiptSweep();

  // 4b. Refund events. A refund is its own Paymob transaction; it must never
  // be treated as a payment. Booked at most once, safe for late/duplicate callbacks.
  {
    const md = (webhookResult.metadata ?? {}) as { isRefund?: boolean; refundSucceeded?: boolean; parentTransactionId?: string };
    if (webhookResult.status === 'refunded' || md.isRefund) {
      try {
        const { reconcileRefundEvent } = await import('@/lib/finance/refunds');
        const r = md.isRefund
          ? await reconcileRefundEvent({
              refundTxnId: webhookResult.providerTransactionId,
              parentTxnId: md.parentTransactionId,
              succeeded: md.refundSucceeded === true,
              amountCents: webhookResult.amount !== undefined ? Math.round(webhookResult.amount * 100) : undefined,
            })
          : { outcome: 'ignored' as const };
        logPaymentEvent({
          level: r.outcome === 'needs_review' ? 'warn' : 'info',
          operation: 'handleWebhook',
          provider: webhookResult.provider,
          paymentReference: webhookResult.paymentReference,
          success: true,
          message: `Refund event: ${r.outcome}`,
          durationMs: Date.now() - startTime,
        });
        markEventProcessed(`refund:${r.outcome}`);
        return NextResponse.json({ ok: true, refund: r.outcome });
      } catch (refundErr) {
        console.error('[webhook] refund reconcile failed', refundErr instanceof Error ? refundErr.message : refundErr);
        return NextResponse.json({ ok: true, refund: 'error' });
      }
    }
  }

  // 5. Get the order (reuse pre-resolved if available, otherwise look up)
  let o: OrderRow | null = preResolvedOrder;

  if (!o) {
    // No pre-resolved order → look up by webhookResult.orderId
    if (!webhookResult.orderId) {
      logPaymentEvent({
        level: 'warn',
        operation: 'handleWebhook',
        provider: webhookResult.provider,
        success: false,
        errorCode: 'ORDER_NOT_FOUND',
        message: 'Callback has no orderId (special_reference missing)',
        durationMs: Date.now() - startTime,
      });
      return NextResponse.json({ ok: true, ignored: 'no_order_ref' });
    }

    const { data: order, error: orderErr } = await supabaseServer
      .from('orders')
      // v118: include checkout_session_id for the session-expansion path
      .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id')
      .eq('id', webhookResult.orderId)
      .maybeSingle();

    if (orderErr || !order) {
      // ── Multi-subject checkout session fallback (Phase 14) ──
      //
      // The webhookResult.orderId didn't match any order by `id`.
      // It might be a `checkout_session_id` from the multi-subject
      // checkout flow (POST /api/student/checkout/sessions/[id]/pay
      // sets Paymob's special_reference = session_id).
      //
      // Look up all orders WHERE checkout_session_id = orderId.
      // If found, validate + activate each one.
      //
      // Security:
      //   - We do NOT trust webhookResult.orderId as a session_id
      //     without validation. The lookup is parameterized.
      //   - The Paymob HMAC verification already happened inside
      //     PaymentService.handleWebhook (above) — we only reach this
      //     point with a verified callback.
      //   - The amount validation uses SUM(orders.amount) to match
      //     webhookResult.amount (the total Paymob received).
      //   - The currency validation uses the session's currency
      //     (all orders share the same currency — enforced at session
      //     creation in /api/student/checkout/sessions).
      //   - Per-order activation: each order gets its OWN
      //     `provider_payment_id` (`${paymobTxId}:${order.id}`) so
      //     the `payments` UNIQUE(provider_payment_id) constraint
      //     is satisfied AND each order has its own payment row +
      //     financial_ledger entry.
      //   - Idempotency: if the webhook is replayed, the RPC returns
      //     `already_paid` for each order (the RPC's existing
      //     idempotency).
      const { data: sessionOrders, error: sessionErr } = await supabaseServer
        .from('orders')
        .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id')
        .eq('checkout_session_id', webhookResult.orderId);

      if (sessionErr || !sessionOrders || sessionOrders.length === 0) {
        // v124 FIX: THIRD fallback — search by provider_order_ref.
        // Paymob sometimes returns its own numeric Order ID (e.g.,
        // "628045496") as merchant_order_id instead of our sessionId.
        // In multi-checkout, provider_order_ref is stored on the FIRST
        // order only. If we find that order, the v118 expansion logic
        // below will expand to all session siblings via checkout_session_id.
        const { data: orderByRef, error: refErr } = await supabaseServer
          .from('orders')
          .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id')
          .eq('provider_order_ref', webhookResult.orderId)
          .maybeSingle();

        if (refErr || !orderByRef) {
          // Not found by id, session_id, or provider_order_ref — give up.
          // Gateways retry deliveries, and a retry can outlive the order it
          // belongs to (a test order we deleted, a session whose checkout was
          // abandoned and cleaned up). Nothing moved, nothing to fix: log it
          // as information so a deleted order does not read as an anomaly on
          // every retry.
          // Before giving up: the id may belong to a coin top-up. Coins live on their own rail,
          // and a coin order is settled by the provider's read-back, never by this callback's
          // word — but this callback is the signal that a coin payment exists, so hand it over
          // instead of dropping it. Course orders above are untouched.
          const coinOrder = await loadCoinOrder(webhookResult.orderId);
          if (coinOrder) {
            // A callback we have already verified is the strongest evidence of payment we hold;
            // the provider's read-back is only the fallback (it lags right after a payment).
            const settlement = await creditCoinOrderFromVerifiedWebhook({
              orderId: webhookResult.orderId,
              status: webhookResult.status,
              transactionId: webhookResult.providerTransactionId ?? webhookResult.paymentReference ?? null,
              amount: webhookResult.amount ?? null,
              currency: webhookResult.currency ?? null,
            });
            logPaymentEvent({
              level: settlement.outcome === 'credited' ? 'info' : 'warn',
              operation: 'handleWebhook',
              provider: webhookResult.provider,
              orderId: webhookResult.orderId,
              success: settlement.outcome === 'credited',
              errorCode: `COIN_${settlement.outcome.toUpperCase()}`,
              message: `Coin top-up handed to the coin rail: ${settlement.outcome}`,
              durationMs: Date.now() - startTime,
            });
            return NextResponse.json({ ok: true, coin: settlement.outcome });
          }

          logPaymentEvent({
            level: 'info',
            operation: 'handleWebhook',
            provider: webhookResult.provider,
            orderId: webhookResult.orderId,
            success: true,
            errorCode: 'ORDER_NOT_FOUND',
            message: `Late or duplicate delivery for an order that no longer exists — ignored: ${webhookResult.orderId}`,
            durationMs: Date.now() - startTime,
          });
          return NextResponse.json({ ok: true, ignored: 'order_not_found' });
        }

        // Found by provider_order_ref — use as `o` and let the v118
        // session-expansion logic below handle the siblings.
        console.info('[webhook:v124] found order by provider_order_ref, expanding session', {
          orderId: (orderByRef as { id: string }).id,
          sessionId: (orderByRef as { checkout_session_id: string | null }).checkout_session_id,
        });
        o = orderByRef as OrderRow;
        // Fall through to the v118 expansion + single-order activation below.
      } else {
      const sessOrders = sessionOrders as Array<{
        id: string;
        student_id: string;
        subject_id: string;
        amount: number;
        base_amount: number | null;
        fees_total: number | null;
        grand_total: number | null;
        currency: string;
        status: string;
        gateway_id: string | null;
        checkout_session_id: string | null;
      }>;

      // Validate SUM(orders.grand_total) == webhookResult.amount
      // (Paymob reports the total in major units; convert to cents
      //  for comparison with the per-order amounts).
      // v88 — use grand_total (= base_amount + fees_total) which is
      // what we sent to Paymob. Fall back to orders.amount for orders
      // created before v88.
      const sessionTotal = sessOrders.reduce((sum, o) => sum + Number(o.grand_total ?? o.amount), 0);
      if (webhookResult.amount !== undefined && Math.abs(webhookResult.amount - sessionTotal) > 0.01) {
        logPaymentEvent({
          level: 'error',
          operation: 'handleWebhook',
          provider: webhookResult.provider,
          orderId: webhookResult.orderId,
          success: false,
          errorCode: 'AMOUNT_MISMATCH',
          message: `Session total ${sessionTotal} got ${webhookResult.amount}`,
          durationMs: Date.now() - startTime,
        });
        const anomaly = await recordPaymentAnomaly({
          kind: 'session_amount_mismatch',
          provider: webhookResult.provider,
          providerRef: webhookResult.orderId ?? null,
          expected: sessionTotal,
          received: webhookResult.amount ?? null,
          currency: webhookResult.currency ?? null,
          detail: 'Session total did not match the provider amount',
        });
        // v337: never answer 200 as though the mismatch were recorded when it was not.
        // 503 makes the provider retry the same callback, and the dedupe index keeps
        // the retry from creating a second row.
        if (!anomaly.recorded) {
          return NextResponse.json(
            { ok: false, error: 'anomaly_not_recorded', detail: anomaly.error },
            { status: 503 },
          );
        }
        return NextResponse.json({ ok: true, ignored: 'session_amount_mismatch' });
      }

      // Validate all session orders share the same currency
      const sessionCurrencies = new Set(sessOrders.map((o) => o.currency));
      if (webhookResult.currency && !sessionCurrencies.has(webhookResult.currency)) {
        logPaymentEvent({
          level: 'error',
          operation: 'handleWebhook',
          provider: webhookResult.provider,
          orderId: webhookResult.orderId,
          success: false,
          errorCode: 'CURRENCY_MISMATCH',
          message: `Session currencies ${Array.from(sessionCurrencies).join(',')} got ${webhookResult.currency}`,
          durationMs: Date.now() - startTime,
        });
        const anomaly = await recordPaymentAnomaly({
          kind: 'session_currency_mismatch',
          provider: webhookResult.provider,
          providerRef: webhookResult.orderId ?? null,
          expected: Array.from(sessionCurrencies).join(','),
          received: webhookResult.currency ?? null,
          currency: webhookResult.currency ?? null,
          detail: 'Session currencies did not match the provider currency',
        });
        // v337: never answer 200 as though the mismatch were recorded when it was not.
        // 503 makes the provider retry the same callback, and the dedupe index keeps
        // the retry from creating a second row.
        if (!anomaly.recorded) {
          return NextResponse.json(
            { ok: false, error: 'anomaly_not_recorded', detail: anomaly.error },
            { status: 503 },
          );
        }
        return NextResponse.json({ ok: true, ignored: 'session_currency_mismatch' });
      }

      if (webhookResult.status === 'paid') {
        // Activate each order in the session.
        // Use a per-order unique provider_payment_id so the payments
        // table UNIQUE constraint is satisfied and each order has its
        // own payment row + financial_ledger entry.
        const basePaymobTxId = webhookResult.providerTransactionId || `gateway_${randomUUID()}`;
        const activationResults: Array<{ order_id: string; success: boolean; already_paid?: boolean; error?: string }> = [];

        for (const sessOrder of sessOrders) {
          // Idempotency check — skip if already paid
          if (sessOrder.status === 'paid') {
            // P0 FIX: even if the order is already marked 'paid', the
            // financial_ledger row may be missing if the previous RPC run
            // crashed mid-function. Re-check existence before skipping.
            const { data: existingLedger } = await supabaseServer
              .from('financial_ledger')
              .select('id')
              .eq('order_id', sessOrder.id)
              .maybeSingle();
            if (existingLedger) {
              activationResults.push({ order_id: sessOrder.id, success: true, already_paid: true });
              continue;
            }
            // No ledger row — fall through to re-invoke the RPC. The
            // post-v85 RPC is idempotent and will reconcile the ledger
            // without double-charging.
            logPaymentEvent({
              level: 'warn',
              operation: 'handleWebhook',
              provider: webhookResult.provider,
              orderId: sessOrder.id,
              success: true,
              errorCode: 'PAID_BUT_NO_LEDGER',
              message: `Session order is paid but financial_ledger row is missing — re-invoking RPC to reconcile`,
              durationMs: Date.now() - startTime,
            });
          }

          // C12 — Cancelled-Order Race Recovery
          // If the order was cancelled by the teacher BEFORE the webhook
          // arrived, the student has paid on Paymob but the platform
          // flipped the order to 'cancelled'. Atomically flip it back
          // to 'pending' so activation can proceed normally. The RPC
          // is conservative — it returns FALSE for failed/refunded
          // statuses, so those orders are still skipped below.
          if (sessOrder.status === 'cancelled') {
            const perOrderPaymentIdForUncancel = `${basePaymobTxId}:${sessOrder.id}`;
            const { data: uncancelOk, error: uncancelErr } = await supabaseServer.rpc(
              'uncancel_order_if_payment_received',
              {
                p_order_id: sessOrder.id,
                p_provider_payment_id: perOrderPaymentIdForUncancel,
              },
            );

            if (uncancelErr || uncancelOk === false) {
              logPaymentEvent({
                level: 'warn',
                operation: 'handleWebhook',
                provider: webhookResult.provider,
                orderId: sessOrder.id,
                success: false,
                errorCode: 'C12_UNCANCEL_FAILED',
                message: `Order was cancelled; uncancel RPC returned ${uncancelOk} (err=${uncancelErr?.message ?? 'none'})`,
                durationMs: Date.now() - startTime,
              });
              activationResults.push({ order_id: sessOrder.id, success: false, error: `cancelled+uncancel_failed` });
              continue;
            }

            // Uncancel succeeded — flip the local status so the next
            // check lets us proceed with normal activation.
            sessOrder.status = 'pending';

            // Notify the admin about the race condition so they can
            // audit it. Non-blocking, best-effort.
            try {
              const { data: adminUsers } = await supabaseServer
                .from('users')
                .select('id')
                .in('role', ['admin', 'superadmin'])
                .eq('account_status', 'active')
                .limit(10);
              const { notifyUsers } = await import('@/lib/notifications-service');
              const adminIds = (adminUsers ?? []).map((u: { id: string }) => u.id);
              if (adminIds.length > 0) {
                notifyUsers(
                  adminIds,
                  'system',
                  'تنبيه: سباق إلغاء الطلب (C12)',
                  `وصلت webhook دفعة لطلب كان مُلغى (الطالب دفع قبل الإلغاء). تم استعادة الطلب وتفعيل الاشتراك تلقائياً. معرّف الطلب: ${sessOrder.id.slice(0, 8)}…`,
                  '/admin/financial',
                ).catch((err) => {
                  console.warn('[webhook] notifyUsers failed (non-fatal):', err?.message || err);
                });
              }
            } catch (notifyErr) {
              console.warn('[webhook] admin lookup failed (non-fatal):', notifyErr);
            }

            logPaymentEvent({
              level: 'warn',
              operation: 'handleWebhook',
              provider: webhookResult.provider,
              orderId: sessOrder.id,
              success: true,
              errorCode: 'C12_UNCANCEL_OK',
              message: `Order was cancelled but payment confirmed; uncancelled back to pending`,
              durationMs: Date.now() - startTime,
            });
          }

          // Skip non-pending orders (failed/refunded/etc.)
          if (sessOrder.status !== 'pending') {
            // v257 — an already-paid order receiving a DIFFERENT transaction is a
            // duplicate charge: record it and alert, never refund or re-activate.
            if (sessOrder.status === 'paid') {
              try {
                const { recordDuplicateChargeIfAny } = await import('@/lib/payment/duplicate-charge-record');
                await recordDuplicateChargeIfAny({
                  orderId: sessOrder.id,
                  provider: webhookResult.provider ?? provider ?? 'unknown',
                  providerTransactionId: webhookResult.providerTransactionId,
                  amount: webhookResult.amount,
                  currency: webhookResult.currency ?? sessOrder.currency,
                  gatewayId: sessOrder.gateway_id ?? resolvedGatewayId ?? null,
                  occurredAt: webhookResult.paidAt ?? null,
                });
              } catch (dupErr) {
                console.warn('[webhook] duplicate-charge record failed (non-fatal):', (dupErr as Error)?.message);
              }
            }
            activationResults.push({ order_id: sessOrder.id, success: false, error: `status=${sessOrder.status}` });
            continue;
          }

          const perOrderPaymentId = `${basePaymobTxId}:${sessOrder.id}`;
          // v299: post the fee Kashier actually charged, split across the session's orders.
          const feeParams = await activationFeeParams({
            gatewayId: sessOrder.gateway_id ?? resolvedGatewayId ?? null,
            transactionId: perOrderPaymentId,
            providerFee,
            currency: sessOrder.currency,
            orderId: sessOrder.id,
            siblings: orderMinorUnits(sessOrders.map((s) => ({ id: s.id, amount: Number(s.grand_total ?? s.amount) }))) ?? [],
          });
          const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
            'activate_subscription_after_payment',
            {
              ...feeParams,
              p_order_id: sessOrder.id,
              p_provider_payment_id: perOrderPaymentId,
              // v88 — pass grand_total (= base + fees) to match what was sent to Paymob
              p_amount: Number(sessOrder.grand_total ?? sessOrder.amount),
              p_currency: sessOrder.currency,
              p_status: 'paid',
              p_raw_payload: {
                ...webhookResult.metadata,
                checkout_session_id: webhookResult.orderId,
                session_total: sessionTotal,
                paymob_transaction_id: basePaymobTxId,
              },
              p_confirmed_by: null,
            },
          );

          if (rpcErr) {
            logPaymentEvent({
              level: 'error',
              operation: 'handleWebhook',
              provider: webhookResult.provider,
              orderId: sessOrder.id,
              success: false,
              errorCode: 'RPC_ERROR',
              message: rpcErr.message,
              durationMs: Date.now() - startTime,
            });
            activationResults.push({ order_id: sessOrder.id, success: false, error: rpcErr.message });
            continue;
          }

          const result = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean; already_processed?: boolean }) ?? {};
          activationResults.push({
            order_id: sessOrder.id,
            success: result.success === true,
            already_paid: result.already_paid === true,
            error: result.error,
          });
        }

        logPaymentEvent({
          level: 'info',
          operation: 'handleWebhook',
          provider: webhookResult.provider,
          orderId: webhookResult.orderId,
          paymentReference: webhookResult.paymentReference,
          success: true,
          message: `Session activated ${activationResults.filter(r => r.success).length}/${sessOrders.length} orders`,
          durationMs: Date.now() - startTime,
        });

        markEventProcessed('session_paid');
        return NextResponse.json({
          ok: true,
          success: true,
          session_id: webhookResult.orderId,
          activated_orders: activationResults,
        });
      }

      // Handle failed/cancelled for the session
      if (webhookResult.status === 'failed' || webhookResult.status === 'cancelled') {
        await supabaseServer
          .from('orders')
          .update({ status: webhookResult.status, updated_at: new Date().toISOString() })
          .eq('checkout_session_id', webhookResult.orderId)
          .eq('status', 'pending');

        logPaymentEvent({
          level: 'warn',
          operation: 'handleWebhook',
          provider: webhookResult.provider,
          orderId: webhookResult.orderId,
          success: false,
          message: `Session ${webhookResult.status}`,
          durationMs: Date.now() - startTime,
        });

        return NextResponse.json({ ok: true, status: webhookResult.status });
      }

      // Pending or other — no action
      return NextResponse.json({ ok: true, status: webhookResult.status });
      } // end else (session path)
    } // end if (orderErr || !order)

    // v124: if we found the order by provider_order_ref above, `o` is
    // already set. When the order was found by orders.id (the normal case),
    // set it here, OUTSIDE the not-found branch (it used to sit inside it, so
    // `o` stayed null and every paid webhook was ignored as order_not_found).
    if (order) {
      o = order as OrderRow;
    }
  } // end if (!o)

  // v124: if o is still null at this point, we couldn't find the order
  if (!o) {
    logPaymentEvent({
      level: 'warn',
      operation: 'handleWebhook',
      provider: webhookResult.provider,
      orderId: webhookResult.orderId,
      success: false,
      errorCode: 'ORDER_NOT_FOUND',
      message: `Order could not be resolved: ${webhookResult.orderId}`,
      durationMs: Date.now() - startTime,
    });
    return NextResponse.json({ ok: true, ignored: 'order_not_found' });
  }

  // v118 FIX: if the resolved single order is part of a multi-subject
  // checkout session, expand to ALL the session's pending orders and
  // activate them all. Without this, only the first order (the one
  // whose provider_order_ref was stored on Paymob) gets activated —
  // the other orders in the session stay 'pending' forever.
  // This happens because the Paymob callback sometimes returns the
  // first order's UUID (stored in provider_order_ref) instead of the
  // session_id (set as special_reference). The webhook finds the
  // single order but doesn't know about the session siblings.
  if (o && o.checkout_session_id && webhookResult.status === 'paid') {
    console.info('[webhook:v118] single order is part of a checkout session — expanding to all session orders', {
      orderId: o.id,
      sessionId: o.checkout_session_id,
    });

    const { data: sessionOrders, error: sessionErr } = await supabaseServer
      .from('orders')
      .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id')
      .eq('checkout_session_id', o.checkout_session_id)
      .eq('status', 'pending');

    if (sessionErr) {
      console.error('[webhook:v118] failed to fetch session orders', sessionErr.message);
    } else if (sessionOrders && sessionOrders.length >= 1) {
      // v122 FIX: changed 'length > 1' to 'length >= 1'. Even if only 1
      // pending order remains in the session (the others were already
      // activated by a previous webhook), we still need to activate it.
      // The 'length > 1' check was preventing the last pending order in
      // a session from being activated when the first webhook already
      // activated some of the siblings.
      const sessOrders = sessionOrders as Array<{
        id: string; student_id: string; subject_id: string;
        amount: number; base_amount: number | null; fees_total: number | null;
        grand_total: number | null; currency: string; status: string;
        gateway_id: string | null; checkout_session_id: string | null;
      }>;

      const basePaymobTxId = webhookResult.providerTransactionId || `gateway_${randomUUID()}`;
      const activationResults: Array<{ order_id: string; success: boolean; error?: string }> = [];

      for (const sessOrder of sessOrders) {
        if (sessOrder.status !== 'pending') {
          activationResults.push({ order_id: sessOrder.id, success: false, error: `status=${sessOrder.status}` });
          continue;
        }

        const perOrderPaymentId = `${basePaymobTxId}:${sessOrder.id}`;
        // v299: post the fee Kashier actually charged, split across the session's orders.
        const feeParams = await activationFeeParams({
          gatewayId: sessOrder.gateway_id ?? resolvedGatewayId ?? null,
          transactionId: perOrderPaymentId,
          providerFee,
          currency: sessOrder.currency,
          orderId: sessOrder.id,
          siblings: orderMinorUnits(sessOrders.map((s) => ({ id: s.id, amount: Number(s.grand_total ?? s.amount) }))) ?? [],
        });
        const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
          'activate_subscription_after_payment',
          {
            ...feeParams,
            p_order_id: sessOrder.id,
            p_provider_payment_id: perOrderPaymentId,
            p_amount: Number(sessOrder.grand_total ?? sessOrder.amount),
            p_currency: sessOrder.currency,
            p_status: 'paid',
            p_raw_payload: {
              ...webhookResult.metadata,
              checkout_session_id: o.checkout_session_id,
              paymob_transaction_id: basePaymobTxId,
              v18_expansion: true,
            },
            p_confirmed_by: null,
          },
        );

        if (rpcErr) {
          console.error('[webhook:v118] RPC failed for session order', {
            orderId: sessOrder.id,
            error: rpcErr.message,
          });
          activationResults.push({ order_id: sessOrder.id, success: false, error: rpcErr.message });
          continue;
        }

        const result = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean }) ?? {};
        activationResults.push({
          order_id: sessOrder.id,
          success: result.success === true,
          error: result.error,
        });
      }

      logPaymentEvent({
        level: 'info',
        operation: 'handleWebhook',
        provider: webhookResult.provider,
        orderId: o.id,
        success: true,
        message: `[v118] Session expansion activated ${activationResults.filter(r => r.success).length}/${sessOrders.length} orders`,
        durationMs: Date.now() - startTime,
      });

      return NextResponse.json({
        ok: true,
        success: true,
        session_id: o.checkout_session_id,
        activated_orders: activationResults,
      });
    }
  }

  // 6. Validate amount + currency match the internal order
  //    v88 — compare against grand_total (= base_amount + fees_total)
  //    which is what we sent to Paymob. Fall back to orders.amount for
  //    orders created before the v88 migration (they have grand_total
  //    backfilled to = amount, so the fallback is safe).
  const expectedAmount = Number(o.grand_total ?? o.amount);
  if (webhookResult.amount !== undefined && Math.abs(webhookResult.amount - expectedAmount) > 0.01) {
    logPaymentEvent({
      level: 'error',
      operation: 'handleWebhook',
      provider: webhookResult.provider,
      orderId: o.id,
      success: false,
      errorCode: 'AMOUNT_MISMATCH',
      message: `Expected grand_total=${expectedAmount} (base=${o.base_amount ?? 'n/a'} fees=${o.fees_total ?? 'n/a'}) got ${webhookResult.amount}`,
      durationMs: Date.now() - startTime,
    });
    const anomaly = await recordPaymentAnomaly({
          kind: 'amount_mismatch',
      provider: webhookResult.provider,
      orderId: o.id,
      providerRef: webhookResult.orderId ?? null,
      expected: expectedAmount,
      received: webhookResult.amount ?? null,
      currency: webhookResult.currency ?? null,
      detail: `base=${o.base_amount ?? 'n/a'} fees=${o.fees_total ?? 'n/a'}`,
    });
    // v337: never answer 200 as though the mismatch were recorded when it was not.
    // 503 makes the provider retry the same callback, and the dedupe index keeps
    // the retry from creating a second row.
    if (!anomaly.recorded) {
      return NextResponse.json(
        { ok: false, error: 'anomaly_not_recorded', detail: anomaly.error },
        { status: 503 },
      );
    }
    return NextResponse.json({ ok: true, ignored: 'amount_mismatch' });
  }

  if (webhookResult.currency && webhookResult.currency !== o.currency) {
    logPaymentEvent({
      level: 'error',
      operation: 'handleWebhook',
      provider: webhookResult.provider,
      orderId: o.id,
      success: false,
      errorCode: 'CURRENCY_MISMATCH',
      message: `Expected ${o.currency} got ${webhookResult.currency}`,
      durationMs: Date.now() - startTime,
    });
    const anomaly = await recordPaymentAnomaly({
          kind: 'currency_mismatch',
      provider: webhookResult.provider,
      orderId: o.id,
      providerRef: webhookResult.orderId ?? null,
      expected: o.currency,
      received: webhookResult.currency ?? null,
      currency: webhookResult.currency ?? null,
      detail: 'Order currency did not match the provider currency',
    });
    // v337: never answer 200 as though the mismatch were recorded when it was not.
    // 503 makes the provider retry the same callback, and the dedupe index keeps
    // the retry from creating a second row.
    if (!anomaly.recorded) {
      return NextResponse.json(
        { ok: false, error: 'anomaly_not_recorded', detail: anomaly.error },
        { status: 503 },
      );
    }
    return NextResponse.json({ ok: true, ignored: 'currency_mismatch' });
  }

  // 7. Handle the payment status
  if (webhookResult.status === 'paid') {
    // Check if already paid (idempotency — the RPC handles this too)
    if (o.status === 'paid') {
      // P0 FIX: even if the order is already marked 'paid', the
      // financial_ledger row may be missing if the previous RPC run
      // crashed mid-function (the v78 RPC had RETURN-before-ledger
      // bugs). Re-invoke the RPC to reconcile the ledger — after the
      // v85 migration, the RPC is idempotent and will only INSERT the
      // missing row (ON CONFLICT DO NOTHING), no double-charge.
      const { data: existingLedger } = await supabaseServer
        .from('financial_ledger')
        .select('id')
        .eq('order_id', o.id)
        .maybeSingle();
      if (existingLedger) {
        // v257 — a DIFFERENT transaction on an already-paid order is money taken
        // for something the student already owns. Record it as an append-only
        // event and alert the admins; nothing is refunded and the ledger is
        // never touched. A repeated callback for the same charge is ignored.
        try {
          const { recordDuplicateChargeIfAny } = await import('@/lib/payment/duplicate-charge-record');
          const dup = await recordDuplicateChargeIfAny({
            orderId: o.id,
            provider: webhookResult.provider ?? provider ?? 'unknown',
            providerTransactionId: webhookResult.providerTransactionId,
            amount: webhookResult.amount,
            currency: webhookResult.currency ?? o.currency,
            gatewayId: o.gateway_id ?? resolvedGatewayId ?? null,
            occurredAt: webhookResult.paidAt ?? null,
          });
          if (dup.recorded) {
            logPaymentEvent({
              level: 'warn',
              operation: 'handleWebhook',
              provider: webhookResult.provider,
              orderId: o.id,
              success: true,
              errorCode: 'DUPLICATE_CHARGE_DETECTED',
              message: 'Second distinct transaction on an already-paid order — event recorded, no refund issued',
              durationMs: Date.now() - startTime,
            });
          }
        } catch (dupErr) {
          console.warn('[webhook] duplicate-charge record failed (non-fatal):', (dupErr as Error)?.message);
        }
        // Ledger exists — true idempotent path
        logPaymentEvent({
          level: 'info',
          operation: 'handleWebhook',
          provider: webhookResult.provider,
          orderId: o.id,
          success: true,
          errorCode: 'ALREADY_PAID',
          message: 'Order already paid + ledger exists — idempotent success',
          durationMs: Date.now() - startTime,
        });
        markEventProcessed('already_paid');
        return NextResponse.json({ ok: true, already_paid: true });
      }
      // No ledger row → fall through to re-invoke the RPC. The RPC
      // (post-v85) will reconcile the ledger without double-charging.
      logPaymentEvent({
        level: 'warn',
        operation: 'handleWebhook',
        provider: webhookResult.provider,
        orderId: o.id,
        success: true,
        errorCode: 'PAID_BUT_NO_LEDGER',
        message: 'Order is paid but financial_ledger row is missing — re-invoking RPC to reconcile',
        durationMs: Date.now() - startTime,
      });
    }

    // Call the existing RPC — atomic + idempotent
    // v88 — pass grand_total as p_amount (= what Paymob charged the student).
    // The v89 RPC's amount_mismatch check compares against orders.grand_total.
    // v299: post the fee Kashier actually charged for this transaction.
    const feeParams = await activationFeeParams({
      gatewayId: (o as { gateway_id?: string | null }).gateway_id ?? resolvedGatewayId ?? null,
      transactionId: webhookResult.providerTransactionId ?? null,
      providerFee,
      currency: o.currency,
      orderId: o.id,
      siblings: orderMinorUnits([{ id: o.id, amount: Number(o.grand_total ?? o.amount) }]) ?? [],
    });
    const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
      'activate_subscription_after_payment',
      {
        ...feeParams,
        p_order_id: o.id,
        p_provider_payment_id: webhookResult.providerTransactionId || `gateway_${randomUUID()}`,
        p_amount: Number(o.grand_total ?? o.amount),
        p_currency: o.currency,
        p_status: 'paid',
        p_raw_payload: webhookResult.metadata || {},
        p_confirmed_by: null,
      },
    );

    if (rpcErr) {
      logPaymentEvent({
        level: 'error',
        operation: 'handleWebhook',
        provider: webhookResult.provider,
        orderId: o.id,
        success: false,
        errorCode: 'RPC_ERROR',
        message: rpcErr.message,
        durationMs: Date.now() - startTime,
      });
      return NextResponse.json({ ok: true, error: 'rpc_failed' });
    }

    const result = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean }) ?? {};
    logPaymentEvent({
      level: 'info',
      operation: 'handleWebhook',
      provider: webhookResult.provider,
      orderId: o.id,
      paymentReference: webhookResult.paymentReference,
      success: true,
      message: result.already_paid ? 'Already paid (idempotent)' : 'Subscription activated',
      durationMs: Date.now() - startTime,
    });

    // Auto-payout: a payment just landed, send any teacher's net balance now.
    // No-op unless AUTO_PAYOUT_FEATURE_ENABLED + Paymob Payouts are configured.
    after(async () => {
      try {
        const { sweepAutoPayouts } = await import('@/lib/payment/payout-domain/auto-payout-run');
        await sweepAutoPayouts('auto_payout_system');
      } catch {
        /* never affects the payment webhook */
      }
    });
    markEventProcessed('paid');
    return NextResponse.json({ ok: true, success: true });
  }

  // Handle failed/cancelled status
  if (webhookResult.status === 'failed' || webhookResult.status === 'cancelled') {
    await supabaseServer
      .from('orders')
      .update({ status: webhookResult.status, updated_at: new Date().toISOString() })
      .eq('id', o.id)
      .eq('status', 'pending');

    logPaymentEvent({
      level: 'warn',
      operation: 'handleWebhook',
      provider: webhookResult.provider,
      orderId: o.id,
      success: false,
      message: `Payment ${webhookResult.status}`,
      durationMs: Date.now() - startTime,
    });

    markEventProcessed(webhookResult.status);
    return NextResponse.json({ ok: true, status: webhookResult.status });
  }

  // Pending or other status — no action
  markEventProcessed(webhookResult.status);
  return NextResponse.json({ ok: true, status: webhookResult.status });
}


import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
