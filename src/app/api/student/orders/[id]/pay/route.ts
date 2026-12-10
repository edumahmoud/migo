import { checkOrderFeesMatchGateway } from '@/lib/payment/fee-gateway';
import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';
import { buildIframeCheckout, buildInAppCheckout, isInAppCheckoutEnabled, normalizeWalletMsisdn, parseKashierSessionUrl, publicKeyFromResult, type IframeCheckout, type InAppCheckout } from '@/lib/payment/in-app-checkout';
import { resolveEmbeddedCheckout } from '@/lib/payment/embedded-checkout';
import { PAYMENT_CLAIM_WINDOW_MS, shouldReuseAttempt } from '@/lib/payment/attempt-reuse';
import { decideSessionAction, isKashierCheckoutUrl, type PreviousSessionStatus } from '@/lib/payment/session-guard';

// Import the payment core (registers the Paymob adapter)
import '@/lib/payment/providers/all';
import { PaymentService, isPaymentError } from '@/lib/payment';
import { categorizePaymentError } from '@/lib/student/payment-error-categories';

/**
 * POST /api/student/orders/[id]/pay
 *
 * Initiates a Paymob payment for the given order.
 *
 * Flow:
 *   1. Validate the student owns the order + it's 'pending'.
 *   2. Call PaymentService.createPayment() → Paymob Intention API.
 *      The gateway is resolved in this priority:
 *        a. order.gateway_id (if set — the gateway snapshot from a
 *           previous /pay attempt)
 *        b. The default gateway (is_default=true in payment_gateways)
 *   3. Update the order with provider_order_ref (intention ID) +
 *      gateway_id (gateway snapshot — even if it was already set, we
 *      re-confirm it).
 *   4. Return the Paymob hosted checkout URL.
 *
 * The student is redirected to Paymob's hosted checkout page.
 * After payment, Paymob sends a webhook to /api/payment/webhook
 * (which verifies HMAC + calls the activation RPC).
 *
 * The redirect URL (after checkout) is for UX only — NOT payment truth.
 * The webhook is the single source of truth.
 *
 * Idempotency: if the order already has a provider_order_ref (a Paymob
 * intention ID), we verify the existing intention's status instead of
 * creating a duplicate.
 *
 * ERROR HANDLING (Phase 14 — categorized gateway errors):
 *   Errors are mapped to specific Arabic user-facing messages via
 *   `categorizePaymentError()`. The category is returned in the
 *   response so the client can show contextual UI (e.g., "stale order"
 *   → suggest creating a new order). The raw provider error is logged
 *   server-side via logPaymentEvent (which strips secrets).
 *
 * STALE ORDER HANDLING:
 *   If `order.gateway_id` is set but the gateway was deleted/disabled
 *   since the order was created, we return `STALE_ORDER` (HTTP 409)
 *   instead of silently switching to a different gateway. The student
 *   should create a new order (the old pending one can be cancelled
 *   by the admin if needed).
 */

/**
 * A stored Paymob checkout URL carries the public key and the per-order client
 * secret as query parameters. Rebuilding the embedded payload from it keeps a
 * resumed session usable inside the sheet instead of dropping the student onto
 * a page with nothing to type into.
 */
function paymobEmbeddedFromCheckoutUrl(url?: string | null): { publicKey: string; clientSecret: string } | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (!parsed.hostname.toLowerCase().endsWith('paymob.com')) return null;
    const publicKey = (parsed.searchParams.get('publicKey') ?? '').trim();
    const clientSecret = (parsed.searchParams.get('clientSecret') ?? '').trim();
    if (!publicKey || !clientSecret) return null;
    return { publicKey, clientSecret };
  } catch {
    return null;
  }
}

interface RouteContext { params: Promise<{ id: string }> }



export async function POST(request: NextRequest, ctx: RouteContext) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'student-orders-id-pay' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id: orderId } = await ctx.params;

  // 1. Fetch the order + validate ownership + status
  //    v88 — include base_amount, fees_total, grand_total so we can
  //    send the grand_total (subscriptions + fees) to Paymob.
  const { data: order, error: orderErr } = await supabaseServer
    .from('orders')
    .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, provider_order_ref, provider_session_id, gateway_id, checkout_session_id, payment_checkout_url, payment_attempt_at, payment_attempt_method')
    .eq('id', orderId)
    .maybeSingle();

  if (orderErr || !order) {
    return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  }

  const o = order as {
    id: string;
    student_id: string;
    subject_id: string;
    amount: number;
    base_amount: number | null;
    fees_total: number | null;
    grand_total: number | null;
    currency: string;
    status: string;
    provider_order_ref: string | null;
  provider_session_id: string | null;
    gateway_id: string | null;
    checkout_session_id: string | null;
    payment_checkout_url: string | null;
    payment_attempt_at: string | null;
    payment_attempt_method: string | null;
  };

  if (o.student_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }
  if (o.status !== 'pending') {
    return NextResponse.json(
      { success: false, error: `حالة الطلب: ${o.status} — لا يمكن الدفع` },
      { status: 400 },
    );
  }
  if (o.amount === 0) {
    return NextResponse.json(
      { success: false, error: 'هذا المقرر مجاني — لا يحتاج للدفع' },
      { status: 400 },
    );
  }
  // Refuse to call /pay on an order that's part of a multi-subject
  // checkout session — those must go through /api/student/checkout/sessions/[id]/pay
  // (which initiates ONE Paymob intention for the whole session).
  if (o.checkout_session_id) {
    return NextResponse.json(
      {
        success: false,
        error: 'هذا الطلب ضمن مجموعة دفعة موحدة. استخدم مسار الدفع الموحد للمجموعة.',
        category: 'PART_OF_SESSION',
        session_id: o.checkout_session_id,
      },
      { status: 409 },
    );
  }

  // 2. Fetch the student's profile for billing data
  const { data: profile } = await supabaseServer
    .from('users')
    .select('email, name, phone')
    .eq('id', auth.user.id)
    .maybeSingle();
  const p = profile as { email: string; name: string | null; phone: string | null } | null;

  // 3. Fetch the subject name for the payment description
  const { data: subject } = await supabaseServer
    .from('subjects')
    .select('name')
    .eq('id', o.subject_id)
    .maybeSingle();
  const subjectName = (subject as { name: string } | null)?.name ?? 'Course Subscription';

  // 4. Call PaymentService.createPayment().
  //    Pass order.gateway_id if it's set (so a re-/pay attempt on a
  //    previously-initiated order uses the SAME gateway snapshot —
  //    not the current default).
  //    If order.gateway_id is NULL (first /pay attempt), the resolver
  //    falls back to the default gateway.
  //
  //    The student can choose a payment method (card vs wallet) via
  //    the `paymentMethod` query param. Default: 'card'.
  let checkoutUrl: string | null = null;
  let paymentReference: string | null = null;
  // Filled from the adapter's own result: the gateway that served this payment.
  let servedProvider: string | null = null;
  let paymentMetadata: Record<string, unknown> | undefined;
  // v234: in-app checkout payload (embedded Pixel). Null unless the flag is on
  // and the gateway returned what the browser needs — the client falls back to
  // the hosted checkout URL when this is null.
  let inAppCheckout: InAppCheckout | null = null;
  // A gateway without an in-page SDK (Kashier) still embeds: its hosted page
  // goes in an iframe and talks to us with postMessage.
  let iframeCheckout: IframeCheckout | null = null;
  // QA preview: the reserved test domain keeps working, but the sheet is no
  // longer gated on it — every account gets the embedded form.
  // v235: the page the student opens to approve a wallet payment, when the
  // gateway returns one. Null for cards and for wallets that push the request.
  let walletApprovalUrl: string | null = null;

  // Parse the requested payment method from the query string
  // (sent by the client-side payment method picker)
  // v88+ — now supports 'fawry' alongside 'card' and 'wallet'
  const methodParam = request.nextUrl.searchParams.get('method');
  const requestedPaymentMethod: 'card' | 'wallet' | 'fawry' =
    methodParam === 'wallet' ? 'wallet' : methodParam === 'fawry' ? 'fawry' : 'card';

  // v235: for a wallet payment the student types the number in our own sheet,
  // so it arrives in the body. It is the ONLY thing the client sends — amount,
  // currency and ownership stay server-side. No number = the hosted checkout,
  // which asks for it itself.
  let walletMsisdn: string | null = null;
  let walletNumberInvalid = false;
  if (requestedPaymentMethod === 'wallet') {
    const raw = await request.text().catch(() => '');
    let sent: unknown = null;
    try {
      sent = raw.trim() ? JSON.parse(raw) : null;
    } catch {
      sent = null;
    }
    const value = sent && typeof sent === 'object' ? (sent as { msisdn?: unknown }).msisdn : undefined;
    if (typeof value === 'string' && value.trim()) {
      walletMsisdn = normalizeWalletMsisdn(value);
      walletNumberInvalid = walletMsisdn === null;
    }
  }
  if (walletNumberInvalid) {
    return NextResponse.json(
      { success: false, error: 'رقم المحفظة مش صحيح — اكتب رقم موبايل مصري 11 رقم.', category: 'INVALID_AMOUNT' },
      { status: 400 },
    );
  }

  // v257 — one live gateway session per order.
  // A card attempt that is still fresh is reused: the student lands back on the
  // same Paymob page instead of a second session that could be paid separately.
  // Past the window the URL may be dead at the gateway, so a fresh attempt is
  // started below rather than leaving the student stuck on an expired page.
  // The sheet's «إعادة المحاولة» sends force_new: the stored session did not
  // draw for this student, so reusing it again would keep them stuck on it.
  const forceNew = request.nextUrl.searchParams.get('force_new') === '1';
  if (
    !forceNew &&
    shouldReuseAttempt({
      checkoutUrl: o.payment_checkout_url,
      attemptAt: o.payment_attempt_at,
      attemptMethod: o.payment_attempt_method,
      requestedMethod: requestedPaymentMethod,
    })
  ) {
    // A reused session is still an embeddable one: hand the sheet the same
    // session URL instead of sending the student out to the gateway's page.
    // Only a gateway that cannot embed keeps the hosted notice.
    const reusedSession = parseKashierSessionUrl(o.payment_checkout_url);
    const reusedIframe = buildIframeCheckout({
      enabled: isInAppCheckoutEnabled(),
      provider: reusedSession ? 'kashier' : '',
      paymentMethod: requestedPaymentMethod,
      sessionId: reusedSession?.sessionId ?? null,
      mode: reusedSession?.mode,
    });
    // A resumed Paymob session keeps its embedded form: the same payload shape
    // the fresh attempt returns, rebuilt from the stored session URL.
    const reusedPaymob = paymobEmbeddedFromCheckoutUrl(o.payment_checkout_url);
    const reusedInApp = buildInAppCheckout({
      enabled: isInAppCheckoutEnabled(),
      provider: reusedPaymob ? 'paymob' : '',
      paymentMethod: requestedPaymentMethod,
      clientSecret: reusedPaymob?.clientSecret ?? null,
      publicKey: reusedPaymob?.publicKey ?? null,
    });
    const embedded = Boolean(reusedInApp || reusedIframe);
    return NextResponse.json({
      success: true,
      checkout_url: o.payment_checkout_url,
      payment_reference: o.provider_order_ref,
      provider: 'card',
      metadata: null,
      in_app: reusedInApp,
      iframe_checkout: reusedIframe,
      checkout_mode: embedded ? 'embedded' : 'hosted',
      hosted_redirect: embedded ? null : { reason: 'session-reused' },
      wallet_approval_url: null,
      reused: true,
      message: 'تم استئناف جلسة الدفع المفتوحة.',
    });
  }

  // One order, one chargeable session: a sheet closed at 3-DS, or a success
  // whose webhook has not landed yet, must not leave a second Kashier session
  // that can be paid for the same order. `decideSessionAction` holds the rule;
  // the gateway is only asked when the stored reference is a session id it can
  // resolve. See src/lib/payment/session-guard.ts.
  // Read the session back with the gateway's own session id. Rows created before
  // v266 only carry it inside the checkout URL, so that stays as a fallback.
  const storedSessionId =
    o.provider_session_id ?? parseKashierSessionUrl(o.payment_checkout_url)?.sessionId ?? null;

  let previousStatus: PreviousSessionStatus = null;
  if (o.provider_order_ref && isKashierCheckoutUrl(o.payment_checkout_url)) {
    const readBack = await PaymentService.verifyPayment(
      {
        paymentReference: storedSessionId ?? o.provider_order_ref,
        providerOrderReference: o.provider_order_ref,
      },
      o.gateway_id ?? undefined,
    ).catch(() => null);
    // 'unknown' means we never got an answer; it must not look like a live
    // session, or the student is parked on a session that may never complete.
    previousStatus = (readBack?.metadata as { readbackFailed?: boolean } | undefined)?.readbackFailed
      ? 'unknown'
      : readBack?.status ?? 'unknown';
  }

  const sessionAction = decideSessionAction({
    providerRef: o.provider_order_ref,
    checkoutUrl: o.payment_checkout_url,
    previousStatus,
    attemptAgeMs: o.payment_attempt_at ? Date.now() - new Date(o.payment_attempt_at).getTime() : null,
  });

  if (sessionAction === 'refuse-paid') {
    return NextResponse.json(
      {
        success: false,
        error: 'تم استلام دفعتك ويجري تأكيدها. لا تعِد الدفع لنفس المقرر.',
        category: 'PAYMENT_ALREADY_PAID',
        payment_reference: o.provider_order_ref,
      },
      { status: 409 },
    );
  }

  if (sessionAction === 'reuse') {
    const pendingSession = parseKashierSessionUrl(o.payment_checkout_url);
    const pendingIframe = buildIframeCheckout({
      enabled: isInAppCheckoutEnabled(),
      provider: pendingSession ? 'kashier' : '',
      paymentMethod: requestedPaymentMethod,
      sessionId: pendingSession?.sessionId ?? null,
      mode: pendingSession?.mode,
    });
    const pendingEmbedded = Boolean(pendingIframe);
    return NextResponse.json({
      success: true,
      checkout_url: o.payment_checkout_url,
      payment_reference: o.provider_order_ref,
      provider: 'card',
      metadata: null,
      in_app: null,
      iframe_checkout: pendingIframe,
      checkout_mode: pendingEmbedded ? 'embedded' : 'hosted',
      hosted_redirect: pendingEmbedded ? null : { reason: 'session-reused' },
      wallet_approval_url: null,
      reused: true,
      message: 'تم استئناف جلسة الدفع المفتوحة.',
    });
  }

  try {
    // The previous reference is NOT cleared here any more. Clearing it opened a
    // window where the order pointed at nothing: a webhook arriving in that
    // window could not find the order it was paying for, and the session it
    // reports on was real money. The new attempt overwrites these columns when
    // the gateway accepts it (saveAttempt); if creation fails, the old
    // reference stays, which is exactly what a late webhook needs to settle.
    // The attempt history keeps the old attempt too, superseded once the new one
    // is written.

    // Two taps on Pay used to race: the guard reads, then acts, so both requests
    // could create a session. This conditional update is the claim — only the
    // request that takes it gets to create one.
    //
    // The claim has its own column (v271) rather than reusing payment_attempt_at.
    // payment_attempt_at is what the reuse window above measures, so a claim
    // written into it made a failed creation look like a fresh attempt and the
    // next tap was handed back the very page that had just failed.
    //
    // The window outlives the gateway's own timeout, so a second tap cannot open
    // a second session while the first request is still waiting on the gateway.
    // It is given back as soon as the attempt is recorded or the call fails (see
    // releaseOrderClaim), so the student never waits it out.
    const claimWindowStart = new Date(Date.now() - PAYMENT_CLAIM_WINDOW_MS).toISOString();
    {
      const { data: claimedRows, error: claimErr } = await supabaseServer
        .from('orders')
        .update({ payment_claim_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', o.id)
        .eq('student_id', auth.user.id)
        .eq('status', 'pending')
        .or(`payment_claim_at.is.null,payment_claim_at.lt.${claimWindowStart}`)
        .select('id');
      if (claimErr) {
        return NextResponse.json(
          { success: false, error: 'تعذّر بدء محاولة الدفع، حاول تاني' },
          { status: 500 },
        );
      }
      if (!claimedRows || claimedRows.length === 0) {
        return NextResponse.json(
          { success: false, error: 'جاري إنشاء صفحة دفع بالفعل — استنى لحظة وجرّب تاني', category: 'ATTEMPT_IN_PROGRESS' },
          { status: 409 },
        );
      }
    }

    // Resolve the gateway to use:
    // - If method=fawry → find a Fawry-enabled gateway
    // - Otherwise → use the order's gateway_id or the default gateway
    let gatewayId: string | undefined = o.gateway_id ?? undefined;

    // A pending order that has not been charged yet follows the gateway that is
    // default NOW: the snapshot on the order must not pin a gateway the admin has
    // since replaced. Orders whose fees were computed for one gateway keep their
    // snapshot — switching those would charge a different fee than the student saw.
    if (gatewayId && requestedPaymentMethod !== 'fawry') {
      const { data: defaultGateway } = await supabaseServer
        .from('payment_gateways')
        .select('id')
        .eq('is_default', true)
        .eq('is_enabled', true)
        .maybeSingle();
      const defaultGatewayId = (defaultGateway as { id: string } | null)?.id ?? null;
      if (defaultGatewayId && defaultGatewayId !== gatewayId) {
        const { data: pinnedFeeRows } = await supabaseServer
          .from('order_fees')
          .select('gateway_provider')
          .eq('order_id', o.id)
          .not('gateway_provider', 'is', null);
        if (((pinnedFeeRows ?? []) as unknown[]).length === 0) {
          gatewayId = defaultGatewayId;
        }
      }
    }

    if (requestedPaymentMethod === 'fawry') {
      const { data: fawryGateway, error: fawryErr } = await supabaseServer
        .from('payment_gateways')
        .select('id')
        .eq('provider', 'fawry')
        .eq('is_enabled', true)
        .order('is_default', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (fawryErr || !fawryGateway) {
        // A configuration problem is not a payment attempt: give the claim back
        // so the student is not locked out for the claim window because of it.
        await releaseOrderClaim(o.id);
        return NextResponse.json(
          { success: false, error: 'بوابة فوري غير مُفعّلة — تواصل مع الإدارة' },
          { status: 400 },
        );
      }
      gatewayId = (fawryGateway as { id: string }).id;
    }

    // v210: the fees on this order must come from the gateway that is about to be charged.
    const feeGatewayError = await checkOrderFeesMatchGateway([o.id], gatewayId);
    if (feeGatewayError) {
      await releaseOrderClaim(o.id);
      return NextResponse.json({ success: false, error: feeGatewayError }, { status: 409 });
    }

    // v88 — send grand_total (= base_amount + fees_total) to the gateway.
    const amountToCharge = Number(o.grand_total ?? o.amount);

    // Where the gateway sends the student's browser back to. The card 3DS step
    // hands the whole window to the bank, so the sheet (and its React state) is
    // gone by the time the student returns. The course name and amount ride
    // along as display labels only — the return page never decides anything
    // from them; status comes from the gateway's signed redirect.
    const returnUrl = `${request.nextUrl.origin}/payment/return?payment_callback=success&c=${encodeURIComponent(
      subjectName,
    )}&a=${encodeURIComponent(`${amountToCharge} ${o.currency ?? 'EGP'}`)}`;

    /** Store the attempt's reference only after the gateway accepted it. */
    const saveAttempt = async (
      ref: string | null,
      snapshot: string | null | undefined,
      checkoutUrlForReuse: string | null = null,
      attemptMethod: string | null = null,
      sessionId: string | null = null,
      providerName: string | null = null,
    ) => {
      const base = {
        provider_order_ref: ref,
        provider_session_id: sessionId,
        gateway_id: snapshot ?? gatewayId ?? null,
        // The attempt is recorded, so the claim is over. Clearing it here rather
        // than on the next request keeps a student who retries immediately
        // (force_new) from being told to wait.
        payment_claim_at: null,
        updated_at: new Date().toISOString(),
      };
      const withAttempt = checkoutUrlForReuse
        ? {
            ...base,
            payment_checkout_url: checkoutUrlForReuse,
            payment_attempt_at: new Date().toISOString(),
            payment_attempt_method: attemptMethod,
          }
        : base;
      const write = (payload: Record<string, unknown>) =>
        supabaseServer
          .from('orders')
          .update(payload)
          .eq('id', o.id)
          .eq('student_id', auth.user.id)
          .eq('status', 'pending');
      const { error } = await write(withAttempt);
      // The reference is what the webhook matches on: if the attempt columns are
      // not in the database yet, save the reference on its own rather than lose it.
      if (error && checkoutUrlForReuse) await write(base);

      // Keep the attempt itself, whether or not it produced something payable.
      // The order columns only remember the newest one, and a superseded attempt
      // can still be payable at the gateway, so the history is what
      // reconciliation reads when the order no longer points at anything. A
      // failed attempt is recorded too: "we tried and the gateway refused" is
      // exactly what someone investigating a stuck order needs to see.
      await supabaseServer
        .from('order_payment_attempts')
        .update({ state: 'superseded', superseded_at: new Date().toISOString() })
        .eq('order_id', o.id)
        .eq('state', 'active');
      const { error: attemptErr } = await supabaseServer.from('order_payment_attempts').insert({
        order_id: o.id,
        provider: providerName,
        provider_order_ref: ref,
        provider_session_id: sessionId,
        checkout_url: checkoutUrlForReuse,
        payment_method: attemptMethod,
        state: checkoutUrlForReuse && !error ? 'active' : 'closed',
      });
      if (attemptErr) {
        // 23505 = the partial unique index says another attempt is already
        // active for this order (a concurrent tap). Point the order at that
        // attempt instead of leaving two sessions in play.
        if (attemptErr.code === '23505') {
          const { data: active } = await supabaseServer
            .from('order_payment_attempts')
            .select('provider_order_ref, provider_session_id, checkout_url')
            .eq('order_id', o.id)
            .eq('state', 'active')
            .maybeSingle();
          const activeAttempt = active as { provider_order_ref: string | null; provider_session_id: string | null; checkout_url: string | null } | null;
          if (activeAttempt) {
            await supabaseServer
              .from('orders')
              .update({
                provider_order_ref: activeAttempt.provider_order_ref,
                provider_session_id: activeAttempt.provider_session_id,
                payment_checkout_url: activeAttempt.checkout_url,
                updated_at: new Date().toISOString(),
              })
              .eq('id', o.id)
              .eq('status', 'pending');
          }
          logPaymentEvent({
            level: 'warn',
            operation: 'createPayment',
            provider: providerName ?? undefined,
            orderId: o.id,
            success: true,
            message: 'a concurrent attempt was already active — the order follows that one',
            durationMs: 0,
          });
        } else {
          logPaymentEvent({
            level: 'warn',
            operation: 'createPayment',
            provider: providerName ?? undefined,
            orderId: o.id,
            success: false,
            message: `attempt history not recorded: ${attemptErr.message}`,
            durationMs: 0,
          });
        }
      }
    };

    // v235 — wallet number typed in our own sheet. The gateway sends the
    // approval request to the wallet; the webhook still decides the outcome.
    if (requestedPaymentMethod === 'wallet' && walletMsisdn) {
      const walletResult = await PaymentService.createWalletPayment(
        {
          orderId: o.id,
          amount: amountToCharge,
          currency: o.currency,
          msisdn: walletMsisdn,
          customerEmail: p?.email,
          customerName: p?.name ?? undefined,
          customerPhone: p?.phone ?? undefined,
          description: subjectName,
          redirectUrl: returnUrl,
          // Same order, same Paymob order: a retry must not be answered with
          // the provider's duplicate-order error.
          existingProviderOrderId:
            !o.gateway_id || o.gateway_id === gatewayId
              ? (typeof o.provider_order_ref === 'string' ? o.provider_order_ref : undefined)
              : undefined,
        },
        gatewayId,
      );

      if (!walletResult.success) {
        await releaseOrderClaim(o.id);
        return NextResponse.json(
          {
            success: false,
            error: 'تعذّر بدء الدفع من المحفظة. لم يتم خصم أي مبلغ. حاول مرة أخرى.',
            category: 'PAYMOB_API_REJECTED',
          },
          { status: 502 },
        );
      }

      checkoutUrl = walletResult.approvalUrl ?? null;
      paymentReference = walletResult.paymentReference ?? null;
      servedProvider = walletResult.provider ?? null;
      paymentMetadata = walletResult.metadata;
      walletApprovalUrl = walletResult.approvalUrl ?? null;
      await saveAttempt(
        walletResult.providerOrderReference ?? walletResult.paymentReference ?? null,
        walletResult.gatewayId,
        walletApprovalUrl,
        'wallet',
      );
    } else {
    const result = await PaymentService.createPayment(
      {
        orderId: o.id,
        amount: amountToCharge,
        currency: o.currency,
        customerEmail: p?.email,
        customerName: p?.name ?? undefined,
        customerPhone: p?.phone ?? undefined,
        description: subjectName,
        redirectUrl: returnUrl,
        paymentMethod: requestedPaymentMethod,
      },
      gatewayId,
    );

    if (result.success) {
      checkoutUrl = result.checkoutUrl ?? null;
      paymentReference = result.paymentReference ?? null;
      servedProvider = result.provider ?? null;
      // The adapter's own metadata (Fawry's reference code, …), with the same
      // instruction line the UI showed before.
      const md = result.metadata;
      if (result.provider === 'fawry') {
        paymentMetadata = {
          ...(md ?? {}),
          referenceCode: (md?.referenceCode as string | undefined) ?? paymentReference ?? undefined,
          instructions: (md?.instructions as string | undefined) ?? 'خذ الرمز لأقرب ماكينة فوري',
        };
      } else {
        paymentMetadata = md;
      }
      // v234: the embedded form is offered only by the gateway that actually
      // served this payment, and only for a card attempt.
      inAppCheckout = buildInAppCheckout({
        // Everyone gets the embedded sheet unless the kill switch is set.
        // Nothing here can mark an order paid.
        enabled: isInAppCheckoutEnabled(),
        provider: servedProvider ?? '',
        paymentMethod: requestedPaymentMethod,
        clientSecret: result.clientSecret,
        publicKey: publicKeyFromResult(result),
      });
      iframeCheckout = buildIframeCheckout({
        enabled: isInAppCheckoutEnabled(),
        provider: servedProvider ?? '',
        paymentMethod: requestedPaymentMethod,
        sessionId: (md?.sessionId as string | undefined) ?? null,
        mode: md?.mode === 'test' ? 'test' : 'live',
      });

      // Update the order with the new payment reference + gateway snapshot.
      // This is only saved AFTER the gateway accepted the request — the
      // student's order now has a provider_order_ref that the webhook
      // will match. If the student doesn't complete the payment, the
      // next pay attempt will CLEAR this (see the clearing block above).
      //
      // v113: prefer providerOrderReference (the real Paymob Order ID,
      // numeric like "625912253") over paymentReference (the Intention
      // ID like "pi_test_..." when using the Intention API path).
      // This ensures the transactions log shows the SAME Order ID the
      // user sees in the Paymob dashboard.
      const orderRef = result.providerOrderReference ?? paymentReference;
      await saveAttempt(
        orderRef,
        result.gatewayId,
        checkoutUrl,
        requestedPaymentMethod,
        (md?.sessionId as string | undefined) ?? null,
        servedProvider ?? null,
      );
    } else {
      // PaymentService returned success=false without throwing — rare.
      // Treat as a generic Paymob API rejection.
      logPaymentEvent({
        level: 'warn',
        operation: 'createPayment',
        orderId: o.id,
        success: false,
        errorCode: 'PAYMENT_CREATION_FAILED',
        message: 'PaymentService.createPayment returned success=false without throwing',
      });
      await releaseOrderClaim(o.id);
      return NextResponse.json(
        {
          success: false,
          error: 'تعذّر تجهيز عملية الدفع. لم يتم خصم أي مبلغ. حاول مرة أخرى.',
          category: 'PAYMOB_API_REJECTED',
        },
        { status: 502 },
      );
    }
    }
  } catch (err) {
    // The gateway call failed: hand the claim back before answering, so the
    // student can retry at once instead of being told a session is being made.
    await releaseOrderClaim(o.id);
    // Categorize the error → safe Arabic message + appropriate HTTP status.
    // The raw error code is logged server-side; the client only sees the
    // category + the safe message.
    const categorized = categorizePaymentError(err, o.gateway_id);

    logPaymentEvent({
      level: 'error',
      operation: 'createPayment',
      orderId: o.id,
      success: false,
      errorCode: categorized.underlyingCode ?? 'UNKNOWN',
      message: isPaymentError(err) ? err.message : (err instanceof Error ? err.message : 'unknown error'),
      // NOTE: logPaymentEvent strips `cause` (which may contain Paymob API response body)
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

  // 6. Return the checkout URL for the student to redirect to
  //    v88+ — also return provider + metadata for the Fawry UI branch
  // The provider label is the gateway that actually served this payment, not a
  // guess from the requested method: a new provider needs no change here.
  const providerLabel = servedProvider ?? 'card';
  // What this gateway can do about paying without leaving the app, and — when
  // it cannot — why. The client is required to show the reason instead of
  // navigating away silently.
  const embedded = resolveEmbeddedCheckout({
    provider: servedProvider ?? '',
    paymentMethod: requestedPaymentMethod,
    enabled: isInAppCheckoutEnabled(),
  });
  const hostedRedirectReason = inAppCheckout || iframeCheckout
    ? null
    : (embedded.reason ?? 'gateway-returned-no-client-secret');

  return NextResponse.json({
    success: true,
    checkout_url: checkoutUrl,
    payment_reference: paymentReference,
    provider: providerLabel,
    metadata: paymentMetadata,
    // v234: when present, the client renders the payment form in place instead
    // of navigating away. Absent = hosted checkout exactly as before.
    in_app: inAppCheckout,
    // Kashier: the session URL to render in an iframe (see the sheet component).
    iframe_checkout: iframeCheckout,
    // v236: 'embedded' means the form is in the app; 'hosted' means the student
    // is about to leave for the gateway's own page, and `hosted_redirect.reason`
    // is what the UI must explain first.
    checkout_mode: inAppCheckout || iframeCheckout ? 'embedded' : 'hosted',
    hosted_redirect: hostedRedirectReason ? { reason: hostedRedirectReason } : null,
    // v235: present for a wallet payment the student started with a number.
    wallet_approval_url: walletApprovalUrl,
    message: providerLabel === 'fawry'
      ? 'تم إنشاء رمز فوري — خذه لأقرب ماكينة'
      : 'تم إنشاء دفعة. سيتم تحويلك لبوابة الدفع.',
  });
}

/**
 * Give the payment claim back.
 *
 * A claim is only held while a request is creating a gateway session; a request
 * that fails must release it, or the student is locked out of their own order
 * until the window expires.
 */
async function releaseOrderClaim(orderId: string): Promise<void> {
  const { error } = await supabaseServer
    .from('orders')
    .update({ payment_claim_at: null })
    .eq('id', orderId);
  if (error) {
    // Nothing to recover: the claim expires on its own.
    logPaymentEvent({
      level: 'warn',
      operation: 'createPayment',
      orderId,
      success: false,
      message: `payment claim not released: ${error.message}`,
    });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
