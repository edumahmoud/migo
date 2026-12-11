import { checkOrderFeesMatchGateway } from '@/lib/payment/fee-gateway';
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';

// Import the payment core (registers the Paymob adapter)
import '@/lib/payment/providers/all';
import { PaymentService, isPaymentError } from '@/lib/payment';
import { categorizePaymentError } from '@/lib/student/payment-error-categories';
import { decideSessionAction, isKashierCheckoutUrl, type PreviousSessionStatus } from '@/lib/payment/session-guard';
import { parseKashierSessionUrl } from '@/lib/payment/in-app-checkout';
import { PAYMENT_CLAIM_WINDOW_MS } from '@/lib/payment/attempt-reuse';

/**
 * POST /api/student/checkout/sessions/[id]/pay
 *
 * Initiates ONE Paymob payment for a multi-subject checkout session.
 * The session_id is the value of `orders.checkout_session_id` for all
 * member orders.
 *
 * Flow:
 *   1. Validate the caller is an eligible student.
 *   2. Look up all orders WHERE checkout_session_id = session_id AND
 *      student_id = caller (RLS also enforces this).
 *   3. Validate the session has at least 1 order, all orders are
 *      'pending', all share the same currency, and at least one amount > 0.
 *   4. Compute the total = SUM(orders.amount).
 *   5. Build the Paymob Intention request body:
 *      - amount = total (in cents)
 *      - currency
 *      - special_reference = session_id  ← the webhook uses this to
 *        resolve ALL the session's orders
 *      - items[] = one per order (name = subject name, amount per order)
 *   6. Call PaymentService.createPayment({ orderId: session_id, amount, currency, items, ... }).
 *   7. Update ALL the session's orders: SET gateway_id = resolved_gateway_id.
 *      The Paymob Intention ID is stored on the FIRST order's
 *      `provider_order_ref` (UNIQUE constraint means we can't store
 *      the same Intention ID on multiple orders — but the webhook
 *      resolves via session_id, not via provider_order_ref).
 *   8. Return { checkout_url, payment_reference, session_id }.
 *
 * Idempotency:
 *   - If the session already has a Paymob Intention ID (stored on the
 *     first order's provider_order_ref), we return the existing
 *     checkout URL — we don't create a duplicate intention.
 *   - Calling POST /sessions/[id]/pay twice returns the SAME checkout
 *     URL safely (no double-charge).
 *
 * SECURITY:
 *   - The student cannot supply a price or currency — these come from
 *     the orders table (server-side source of truth).
 *   - The student cannot supply a student_id — it's resolved from auth.
 *   - The Paymob `special_reference` is set to the session_id (not
 *     controllable by the client).
 *   - The webhook will validate that the Paymob amount matches
 *     SUM(orders.amount) before activating any subscription.
 */

interface RouteContext { params: Promise<{ id: string }> }

interface OrderRow {
  id: string;
  student_id: string;
  subject_id: string;
  amount: number;
  currency: string;
  status: string;
  provider_order_ref: string | null;
  provider_session_id?: string | null;
  payment_checkout_url?: string | null;
  payment_attempt_at?: string | null;
  gateway_id: string | null;
  checkout_session_id: string | null;
  subjects: { name: string } | null;
}

export async function POST(request: NextRequest, ctx: RouteContext) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'student-checkout-sessions-id-pay' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: sessionId } = await ctx.params;

  // Validate session_id is a UUID (defense-in-depth — the URL is a UUID
  // pattern in practice, but Next.js doesn't enforce it).
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
    return NextResponse.json(
      { success: false, error: 'معرّف الجلسة غير صالح' },
      { status: 400 },
    );
  }

  // 1. Fetch all orders in this session owned by the caller.
  const { data: ordersData, error: ordersErr } = await supabaseServer
    .from('orders')
    .select(`
      id, student_id, subject_id, amount, currency, status,
      provider_order_ref, provider_session_id, payment_checkout_url, payment_attempt_at,
      gateway_id, checkout_session_id,
      subjects:subject_id (name)
    `)
    .eq('checkout_session_id', sessionId)
    .eq('student_id', auth.user.id);

  if (ordersErr) {
    return NextResponse.json(
      { success: false, error: 'تعذّر جلب طلبات الجلسة' },
      { status: 500 },
    );
  }

  const orders = (ordersData ?? []) as unknown as OrderRow[];

  if (orders.length === 0) {
    return NextResponse.json(
      { success: false, error: 'لا توجد طلبات في هذه الجلسة أو أنها لا تنتمي إليك' },
      { status: 404 },
    );
  }

  // 2. Validate all orders are pending + same currency + have a positive amount.
  for (const o of orders) {
    if (o.status !== 'pending') {
      return NextResponse.json(
        {
          success: false,
          error: `الطلب ${o.id} ليس معلّقًا (حالته: ${o.status})`,
          category: 'ORDER_NOT_PENDING',
        },
        { status: 400 },
      );
    }
    if (Number(o.amount) <= 0) {
      return NextResponse.json(
        {
          success: false,
          error: `الطلب ${o.id} له مبلغ غير صالح (${o.amount})`,
          category: 'INVALID_AMOUNT',
        },
        { status: 400 },
      );
    }
  }

  const currencies = new Set(orders.map((o) => o.currency));
  if (currencies.size > 1) {
    return NextResponse.json(
      {
        success: false,
        error: 'الطلبات في الجلسة لها عملات مختلفة',
        category: 'CURRENCY_MISMATCH',
      },
      { status: 400 },
    );
  }
  const currency = orders[0].currency;

  // 3. Compute the total server-side.
  const totalAmount = orders.reduce((sum, o) => sum + Number(o.amount), 0);

  // 3b. Same session rule as the single-order route: ask the gateway what the
  //     session we stored is doing before starting another one. The reference
  //     lives on the first order, so that is the one read back.
  {
    const anchor = orders.find((o) => o.provider_order_ref) ?? orders[0];
    const storedSessionId =
      anchor.provider_session_id ?? parseKashierSessionUrl(anchor.payment_checkout_url ?? null)?.sessionId ?? null;
    let previousStatus: PreviousSessionStatus = null;
    if (anchor.provider_order_ref && isKashierCheckoutUrl(anchor.payment_checkout_url)) {
      const readBack = await PaymentService.verifyPayment(
        {
          paymentReference: storedSessionId ?? anchor.provider_order_ref,
          providerOrderReference: anchor.provider_order_ref,
        },
        anchor.gateway_id ?? undefined,
      ).catch(() => null);
      previousStatus = (readBack?.metadata as { readbackFailed?: boolean } | undefined)?.readbackFailed
        ? 'unknown'
        : readBack?.status ?? 'unknown';
    }
    const action = decideSessionAction({
      providerRef: anchor.provider_order_ref,
      checkoutUrl: anchor.payment_checkout_url ?? null,
      previousStatus,
      attemptAgeMs: anchor.payment_attempt_at ? Date.now() - new Date(anchor.payment_attempt_at).getTime() : null,
    });
    if (action === 'refuse-paid') {
      return NextResponse.json(
        { success: false, error: 'هذه الجلسة مدفوعة بالفعل — حدّث الصفحة', category: 'ALREADY_PAID' },
        { status: 409 },
      );
    }
    if (action === 'reuse' && anchor.payment_checkout_url) {
      return NextResponse.json({
        success: true,
        checkout_url: anchor.payment_checkout_url,
        payment_reference: anchor.provider_order_ref,
        session_id: sessionId,
        reused: true,
        message: 'لديك صفحة دفع مفتوحة بالفعل لهذه الجلسة',
      });
    }
  }

  // 3c. Claim the session before any gateway call. Two taps used to reach
  //     Kashier/Paymob twice and leave an orphan session behind; this conditional
  //     update lets exactly one request through while another one is still
  //     creating a session.
  //
  //     The claim has its own column (v271) rather than reusing
  //     payment_attempt_at, which is the timestamp the session guard measures: a
  //     claim written into it made a failed creation look like a fresh attempt
  //     and the next tap was handed back the page that had just failed. The
  //     window outlives the gateway's timeout, and the claim is given back as
  //     soon as this request is done — see releaseSessionClaim.
  const claimWindowStart = new Date(Date.now() - PAYMENT_CLAIM_WINDOW_MS).toISOString();
  const claimedOrderIds: string[] = [];
  {
    const { data: claimedRows, error: claimErr } = await supabaseServer
      .from('orders')
      .update({ payment_claim_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('checkout_session_id', sessionId)
      .eq('student_id', auth.user.id)
      .eq('status', 'pending')
      .or(`payment_claim_at.is.null,payment_claim_at.lt.${claimWindowStart}`)
      .select('id');
    if (claimErr) {
      return NextResponse.json({ success: false, error: 'تعذّر بدء محاولة الدفع، حاول تاني' }, { status: 500 });
    }
    if (!claimedRows || claimedRows.length === 0) {
      return NextResponse.json(
        { success: false, error: 'جاري إنشاء صفحة دفع بالفعل — استنى لحظة وجرّب تاني', category: 'ATTEMPT_IN_PROGRESS' },
        { status: 409 },
      );
    }
    for (const row of claimedRows as Array<{ id: string }>) claimedOrderIds.push(row.id);
  }

  // 4. Idempotency: if any order already has a Paymob intention ID
  //    (provider_order_ref set to a Paymob-style ID, not the original
  //    `order_<uuid>` placeholder), return the existing checkout URL.
  //    We can't return a checkout URL without calling Paymob again,
  //    so instead we re-call createPayment — but Paymob's Intention
  //    API is idempotent if the same `special_reference` is sent
  //    (we rely on the adapter/client to handle this; if Paymob creates
  //    a duplicate, the webhook will only activate the orders once due
  //    to the RPC idempotency).

  // 5. Fetch the student's profile for billing data
  const { data: profile } = await supabaseServer
    .from('users')
    .select('email, name, phone')
    .eq('id', auth.user.id)
    .maybeSingle();
  const p = profile as { email: string; name: string | null; phone: string | null } | null;

  // 6. Build the Paymob Intention request via the existing createPayment input.
  //    Note: CreatePaymentInput doesn't have an `items[]` field (types.ts
  //    is in the do-not-modify list). The Paymob adapter builds items[]
  //    internally from `description` + total amount — that's fine for
  //    Paymob's hosted checkout. The student sees the per-course breakdown
  //    in our Payment Summary dialog (before clicking Pay Now).
  //    The `metadata` field IS supported and goes into Paymob's `extras`.
  const description = orders.length === 1
    ? (orders[0].subjects?.name ?? 'Course Subscription')
    : `${orders.length} courses`;

  // 7. Call PaymentService.createPayment — pass sessionId as orderId
  //    so the Paymob adapter sets special_reference = sessionId.
  //    Use the gateway_id snapshot from the first order if set (so a
  //    re-pay attempt uses the same gateway).
  const firstOrderGatewayId = orders[0].gateway_id;

  // v134: Parse the requested payment method from the query string.
  // Fixed: was ignoring 'fawry' — only checked 'wallet' vs 'card'.
  const rawMethod = request.nextUrl.searchParams.get('method');
  const requestedPaymentMethod = rawMethod === 'fawry' ? 'fawry' : (rawMethod === 'wallet' ? 'wallet' : 'card');

  // v210: the fees on these orders must come from the gateway that is about to be charged.
  const feeGatewayError = await checkOrderFeesMatchGateway(orders.map((o) => o.id), undefined);
  if (feeGatewayError) {
    await releaseSessionClaim(claimedOrderIds);
    return NextResponse.json({ success: false, error: feeGatewayError }, { status: 409 });
  }

  try {
    const result = await PaymentService.createPayment(
      {
        orderId: sessionId, // ← special_reference in Paymob
        amount: Number(totalAmount),
        currency,
        customerEmail: p?.email,
        customerName: p?.name ?? undefined,
        customerPhone: p?.phone ?? undefined,
        description,
        redirectUrl: `${request.nextUrl.origin}/?payment_callback=success`,
        paymentMethod: requestedPaymentMethod,
        metadata: {
          checkout_session_id: sessionId,
          order_ids: orders.map((o) => o.id),
          item_count: orders.length,
        },
      },
      firstOrderGatewayId ?? undefined,
    );

    if (!result.success || !result.checkoutUrl) {
      logPaymentEvent({
        level: 'warn',
        operation: 'createPayment',
        orderId: sessionId,
        success: false,
        errorCode: 'PAYMENT_CREATION_FAILED',
        message: 'PaymentService.createPayment returned success=false without throwing',
      });
      await releaseSessionClaim(claimedOrderIds);
      return NextResponse.json(
        {
          success: false,
          error: 'تعذّر تجهيز عملية الدفع. لم يتم خصم أي مبلغ. حاول مرة أخرى.',
          category: 'PAYMOB_API_REJECTED',
        },
        { status: 502 },
      );
    }

    const checkoutUrl = result.checkoutUrl;
    const paymentReference = result.paymentReference ?? null;

    // 8. Update ALL the session's orders with the gateway_id snapshot.
    //    Store the Paymob intention ID on the FIRST order's
    //    provider_order_ref (UNIQUE constraint prevents storing it on
    //    multiple orders — but the webhook resolves via session_id, so
    //    this is just for diagnostics).
    const firstOrderId = orders[0].id;

    await Promise.all([
      // Update all orders with the gateway_id snapshot
      supabaseServer
        .from('orders')
        .update({
          gateway_id: result.gatewayId ?? null,
          // v258: the student has now actually started paying, so these
          // orders become visible to the teacher as pending requests.
          payment_attempt_at: new Date().toISOString(),
          payment_attempt_method: requestedPaymentMethod,
          // The session exists now: the claim has done its job.
          payment_claim_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq('checkout_session_id', sessionId)
        .eq('student_id', auth.user.id)
        .eq('status', 'pending'),

      // Store the Paymob order reference on the first order only (UNIQUE
      // constraint allows only one order per reference at a time).
      // v113: prefer providerOrderReference (real Paymob Order ID, numeric)
      // over paymentReference (Intention ID like "pi_test_...") so the
      // transactions log shows the same Order ID as the Paymob dashboard.
      supabaseServer
        .from('orders')
        .update({
          provider_order_ref: result.providerOrderReference ?? paymentReference,
          provider_session_id: (result.metadata?.sessionId as string | undefined) ?? null,
          payment_checkout_url: checkoutUrl ?? null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', firstOrderId)
        .eq('student_id', auth.user.id)
        .eq('status', 'pending'),
    ]);

    // Keep the attempt for every order in the session: the order columns only
    // remember the newest one, and reconciliation reads the history when an
    // order stops pointing at a reference.
    await supabaseServer
      .from('order_payment_attempts')
      .update({ state: 'superseded', superseded_at: new Date().toISOString() })
      .in('order_id', orders.map((o) => o.id))
      .eq('state', 'active');
    const attemptRef = result.providerOrderReference ?? paymentReference ?? null;
    const attemptRows = orders.map((o) => ({
      order_id: o.id,
      provider: result.provider ?? null,
      provider_order_ref: attemptRef,
      provider_session_id: (result.metadata?.sessionId as string | undefined) ?? null,
      checkout_url: checkoutUrl ?? null,
      payment_method: requestedPaymentMethod,
      state: checkoutUrl ? 'active' : 'closed',
    }));
    const { error: attemptErr } = await supabaseServer.from('order_payment_attempts').insert(attemptRows);
    if (attemptErr) {
      // 23505 = a concurrent request already has an active attempt for one of
      // these orders; the session it created is the one to follow.
      logPaymentEvent({
        level: 'warn',
        operation: 'createPayment',
        provider: result.provider ?? undefined,
        orderId: firstOrderId,
        success: attemptErr.code === '23505',
        message: attemptErr.code === '23505'
          ? 'a concurrent session attempt was already active — leaving it in place'
          : `session attempt history not recorded: ${attemptErr.message}`,
        durationMs: 0,
      });
    }

    return NextResponse.json({
      success: true,
      checkout_url: checkoutUrl,
      payment_reference: paymentReference,
      session_id: sessionId,
      message: `تم إنشاء دفعة موحدة لـ ${orders.length} مقرر بقيمة ${totalAmount.toFixed(2)} ${currency}. سيتم تحويلك لبوابة الدفع.`,
    });
  } catch (err) {
    // The gateway call failed: hand the claim back so the student can retry
    // immediately instead of being told a session is already being created.
    await releaseSessionClaim(claimedOrderIds);
    // Categorize the error → safe Arabic message + appropriate HTTP status.
    const categorized = categorizePaymentError(err, firstOrderGatewayId);

    logPaymentEvent({
      level: 'error',
      operation: 'createPayment',
      orderId: sessionId,
      success: false,
      errorCode: categorized.underlyingCode ?? 'UNKNOWN',
      message: isPaymentError(err) ? err.message : (err instanceof Error ? err.message : 'unknown error'),
    });

    return NextResponse.json(
      {
        success: false,
        error: categorized.userMessageAr,
        category: categorized.category,
      },
      { status: categorized.httpStatus },
    );
  }
}

/**
 * Give the payment claim back on the orders a failed request was holding.
 *
 * A claim is only held while a request is creating a gateway session; leaving it
 * behind after a failure would lock the student out of their own orders until
 * the window expires.
 */
async function releaseSessionClaim(orderIds: string[]): Promise<void> {
  if (orderIds.length === 0) return;
  const { error } = await supabaseServer
    .from('orders')
    .update({ payment_claim_at: null })
    .in('id', orderIds);
  if (error) {
    // Nothing to recover: the claim expires on its own.
    logPaymentEvent({
      level: 'warn',
      operation: 'createPayment',
      success: false,
      message: `payment claim not released: ${error.message}`,
    });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
