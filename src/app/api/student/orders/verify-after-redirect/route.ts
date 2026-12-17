import { activationFeeParams, orderMinorUnits } from '@/lib/finance/activation-fee';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireStudent, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';
// v112: per-teacher commission resolver + v88 fees-on-top split helper
import { getEffectiveCommissionRate, calculateSharesFromOrderFees, OrderFeesSnapshotError } from '@/lib/payment/commission';
import { resolveOrderPeriodDaysForSubject, periodEndFromDays } from '@/lib/payment/period';

// Import the payment core (registers the Paymob adapter)
import '@/lib/payment/providers/all';
import { resolveDefaultGateway } from '@/lib/payment/resolver';
import {
  gatewayForOrder,
  getProviderTransaction,
  listProviderTransactions,
  verifyProviderRedirect,
} from '@/lib/payment/provider-bridge';
import type { ProviderTransaction } from '@/lib/payment/types';
// v110: secure HMAC validation for redirect URL params — replaces the
// old bypassable URL-params check that was removed in commit ffdaca0
// for security reasons. With HMAC validation, we can trust that a valid
// signature = Paymob actually processed the payment (the secret is only
// known to Paymob + our backend).
// v126: Strategy 2 may only activate on POSITIVE proof of capture
// (Paymob API success tx or valid signed redirect) — never on age alone.
import { evaluateTimeBasedVerification } from '@/lib/payment/time-based-verification';
// v255: a signed redirect is only proof for the order it was signed for.
import {
  checkRedirectBinding,
  expectedBindingFor,
  isCompositeRefGuardError,
  isDuplicatePaymentRefError,
  paymentRefForOrder,
  COMPOSITE_REF_GUARD_CODE,
  type BindingOrder,
} from '@/lib/payment/redirect-binding';
import { triggerReceiptSweep } from '@/lib/email/receipts';

/**
 * POST /api/student/orders/verify-after-redirect
 *
 * ROOT SOLUTION for detecting approved Paymob payments.
 *
 * We query Paymob DIRECTLY using the Paymob order ID stored in our DB
 * (orders.provider_order_ref). This works REGARDLESS of:
 *   - Whether the webhook fired (it usually doesn't for Accept API)
 *   - Whether Paymob included transaction ID in the redirect URL
 *   - Whether the Intention API is enabled (we use Accept API)
 *
 * Body: { transactionId?, orderId?, merchantOrderId?, urlParams? }
 *
 * Strategy (in order):
 *   0. NEW: Find the student's pending orders that have a numeric
 *      provider_order_ref → call getOrderTransactions(authToken,
 *      paymob_order_id) → if a successful transaction exists →
 *      activate.
 *   1. If transactionId is provided → call getTransaction directly.
 *   2. If merchantOrderId is provided → look up our order → use
 *      provider_order_ref → call getOrderTransactions.
 *   3. Fall back to checking ALL student's pending orders.
 *
 * For each successfully-verified transaction, the endpoint calls the
 * activate_subscription_after_payment RPC (idempotent).
 */

interface RequestBody {
  transactionId?: string;
  orderId?: string;
  merchantOrderId?: string;
  urlParams?: Record<string, string>;
}

interface OrderRow {
  id: string;
  student_id: string;
  subject_id: string;
  amount: number;
  // v333: period snapshot — fallbacks must honour it instead of assuming 30 days.
  plan_duration_days?: number | null;
  // v110: post-v88 orders carry base_amount + fees_total + grand_total.
  // The activate_subscription_after_payment RPC checks against grand_total
  // (NOT amount) for these orders — so we MUST fetch + pass grand_total.
  // Without this, the RPC returns amount_mismatch and the enrollment fails.
  base_amount: number | null;
  fees_total: number | null;
  grand_total: number | null;
  currency: string;
  status: string;
  gateway_id: string | null;
  checkout_session_id: string | null;
  provider_order_ref: string | null;
}

export async function POST(request: NextRequest) {
  // Any student may verify a payment here, including one still on
  // pending_verification: the payment is often what completes their activation,
  // and a 403 left the money taken with nothing to show for it. Only a
  // suspended account is turned away. Nothing here trusts the caller — every
  // activation goes through the idempotent RPC after the gateway confirms.
  const auth = await requireStudent(request);
  if (!auth.success) return authErrorResponse(auth);
  {
    const { data: accountRow } = await supabaseServer
      .from('users')
      .select('account_status')
      .eq('id', auth.user.id)
      .maybeSingle();
    if ((accountRow as { account_status?: string } | null)?.account_status === 'suspended') {
      return NextResponse.json(
        { success: false, error: 'حسابك موقوف. تواصل مع الإدارة.' },
        { status: 403 },
      );
    }
  }
  triggerReceiptSweep();

  let body: RequestBody;
  try { body = await request.json() as RequestBody; } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const studentId = auth.user.id;

  console.info('[verify-after-redirect:debug] received request', {
    transactionId: body.transactionId,
    orderId: body.orderId,
    merchantOrderId: body.merchantOrderId,
    urlParamsKeys: body.urlParams ? Object.keys(body.urlParams) : [],
    studentId,
  });

  // 1. The gateway must be configured — that is all this route needs up front.
  //    Everything provider-specific (its transaction list, its signed redirect,
  //    a single transaction by id) is asked of the order's own adapter below,
  //    so a new provider needs no change here.
  try {
    await resolveDefaultGateway();
  } catch (err) {
    console.error('[verify-after-redirect:debug] failed to resolve default gateway', {
      error: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { success: false, error: 'بوابة الدفع غير مُهيّأة' },
      { status: 503 },
    );
  }

  // ── Strategy A (already settled): the gateway webhook can beat this redirect.
  //    When the order behind the return is already paid, the money is in and the
  //    subscription is active — answer success instead of asking the gateway to
  //    confirm a payment we already recorded. Without this the page showed
  //    "تعذر تأكيد حالة الدفع" on a paid order (Kashier, 2026-12-08).
  {
    const sinceIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    const { data: settledRows } = await supabaseServer
      .from('orders')
      .select('id, checkout_session_id')
      .eq('student_id', studentId)
      .eq('status', 'paid')
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(5);
    const settled = (settledRows ?? []) as Array<{ id: string; checkout_session_id: string | null }>;
    const wantedOrderId = body.orderId ? String(body.orderId) : null;
    const matches = wantedOrderId ? settled.filter((o) => o.id === wantedOrderId) : settled;
    if (matches.length > 0) {
      console.info('[verify-after-redirect:debug] already settled — answering success', {
        orderIds: matches.map((o) => o.id),
      });
      return NextResponse.json({
        success: true,
        activated: true,
        already_settled: true,
        strategy: 'already_paid',
        order_ids: matches.map((o) => o.id),
        message: 'تم تأكيد الدفع بنجاح',
      });
    }
  }

  // ── Strategy 0 (ROOT): Find the student's pending orders with a
  //    numeric provider_order_ref → query Paymob for transactions ──
  //
  // This is the PRIMARY strategy. It doesn't depend on any URL params
  // or webhook. We just use the Paymob order ID we already have stored.
  //
  console.info('[verify-after-redirect:debug] strategy 0: querying student pending orders via Paymob order ID');

  const { data: pendingOrders, error: pendingErr } = await supabaseServer
    .from('orders')
    .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id, provider_order_ref, plan_duration_days')
    .eq('student_id', studentId)
    .eq('status', 'pending')
    .order('created_at', { ascending: false })
    .limit(10);

  if (pendingErr) {
    console.error('[verify-after-redirect:debug] failed to fetch pending orders', pendingErr);
  }

  const pendingList = (pendingOrders ?? []) as OrderRow[];

  // Filter to orders that have a REAL provider_order_ref (Paymob order/intention ID).
  // Accept BOTH numeric (Accept API) AND UUID (Intention API) values.
  // Only exclude: null, empty, and placeholder values like "order_xxx".
  const ordersWithPaymobRef = pendingList.filter(
    (o) => o.provider_order_ref &&
           o.provider_order_ref.length > 5 &&
           !o.provider_order_ref.startsWith('order_') &&
           !o.provider_order_ref.startsWith('free_'),
  );

  // v122 FIX: also look for PENDING orders that are part of a checkout
  // session but DON'T have their own provider_order_ref. In multi-subject
  // checkout, only the FIRST order gets provider_order_ref (UNIQUE constraint).
  // The other orders in the session have checkout_session_id but no
  // provider_order_ref. If the first order was already activated (status='paid'),
  // we need to find the session_id from the PAID order, then activate the
  // remaining PENDING siblings.
  const pendingSessionOrders = pendingList.filter(
    (o) => o.checkout_session_id &&
           (!o.provider_order_ref ||
            o.provider_order_ref.startsWith('order_') ||
            o.provider_order_ref.startsWith('free_')),
  );

  // For each pending session order, find the session's first order (which
  // has the provider_order_ref) — even if it's already paid — and use its
  // provider_order_ref to query Paymob.
  const sessionIdsToCheck = new Set<string>();
  for (const o of pendingSessionOrders) {
    if (o.checkout_session_id) sessionIdsToCheck.add(o.checkout_session_id);
  }

  // Also check paid orders that have provider_order_ref (the first order in
  // a session that was already activated) — their session siblings may still
  // be pending.
  if (sessionIdsToCheck.size > 0) {
    const { data: paidSessionOrders } = await supabaseServer
      .from('orders')
      .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id, provider_order_ref, plan_duration_days')
      .in('checkout_session_id', Array.from(sessionIdsToCheck))
      .eq('status', 'paid')
      .not('provider_order_ref', 'is', null);

    for (const o of (paidSessionOrders ?? []) as OrderRow[]) {
      if (o.provider_order_ref &&
          o.provider_order_ref.length > 5 &&
          !o.provider_order_ref.startsWith('order_') &&
          !o.provider_order_ref.startsWith('free_') &&
          !ordersWithPaymobRef.some(existing => existing.id === o.id)) {
        ordersWithPaymobRef.push(o);
      }
    }
  }

  console.info('[verify-after-redirect:debug] found pending orders', {
    total: pendingList.length,
    withPaymobRef: ordersWithPaymobRef.length,
    pendingSessionOrders: pendingSessionOrders.length,
    sessionIdsToCheck: sessionIdsToCheck.size,
  });

  if (ordersWithPaymobRef.length > 0) {
    // For each order with a Paymob order ID, query Paymob for transactions
    for (const o of ordersWithPaymobRef) {
      const paymobOrderId = o.provider_order_ref!;

      console.info('[verify-after-redirect:debug] querying Paymob for order transactions', {
        orderId: o.id,
        paymobOrderId,
      });

      let transactions: ProviderTransaction[] = [];
      let orderGateway: Awaited<ReturnType<typeof gatewayForOrder>> | null = null;
      try {
        orderGateway = await gatewayForOrder(o);
        transactions = await listProviderTransactions(orderGateway, paymobOrderId);
      } catch (err) {
        console.warn('[verify-after-redirect:debug] provider transaction query failed', {
          orderId: o.id,
          paymobOrderId,
          error: err instanceof Error ? err.message : String(err),
        });
        // Don't skip — fall through to the signed-redirect path below
      }

      // Find a successful transaction
      let successfulTx = transactions.find((t) => t.success === true);

      // ── v110: SECURE synthetic fallback via HMAC validation ──
      //    The old fallback (removed in commit ffdaca0) trusted raw URL
      //    params (payment_callback=success) — bypassable by anyone who
      //    could POST that param. Now we use the SAME HMAC-SHA512 algorithm
      //    Paymob uses for webhook callbacks. A valid HMAC signature on the
      //    redirect URL params proves:
      //      1. The redirect came from Paymob (only Paymob knows the secret)
      //      2. The data wasn't tampered with (changing any field breaks HMAC)
      //      3. The order ID + amount match what Paymob processed
      //
      //    This restores auto-activation when Paymob API returns no
      //    transactions (timing race, auth issues, etc.) WITHOUT the
      //    security hole that the old fallback had.
      if (!successfulTx && transactions.length === 0 && body.urlParams) {
        // Try to verify the redirect URL's HMAC signature.
        // This requires the gateway's HMAC secret (decrypted from DB).
        try {
          const verified = orderGateway ? await verifyProviderRedirect(orderGateway, body.urlParams) : null;
          if (!verified) {
            console.warn('[verify-after-redirect:debug] gateway has no signed redirect — cannot validate', {
              orderId: o.id,
            });
          } else if (verified.valid) {
            // HMAC is VALID → Paymob signed this redirect.
            // Extract the success flag from the signed params.
            if (verified.successful) {
              // v255: the signature proves the redirect came from the gateway,
              // NOT that it belongs to this order. Bind it before trusting it.
              const bindingExpected = await expectedRedirectBinding(o);
              const binding = checkRedirectBinding({
                signedOrderRef: verified.providerOrderRef,
                signedAmountCents: verified.amountCents,
                expectedOrderRefs: bindingExpected.orderRefs,
                expectedAmountCents: bindingExpected.amountCents,
              });
              if (!binding.ok) {
                console.warn('[verify-after-redirect:debug] signed redirect does not belong to this order — refusing to activate', {
                  orderId: o.id,
                  providerOrderRef: o.provider_order_ref,
                  signedOrderRef: verified.providerOrderRef,
                  signedAmountCents: verified.amountCents,
                  expectedAmountCents: bindingExpected.amountCents,
                  reason: binding.reason,
                });
                logPaymentEvent({
                  level: 'warn',
                  operation: 'verifyPayment',
                  provider: 'paymob',
                  orderId: o.id,
                  success: false,
                  errorCode: `REDIRECT_NOT_BOUND_${binding.reason.toUpperCase()}`,
                  message: 'Signed redirect ignored — it belongs to a different order or amount',
                });
                continue;
              }

              // The signed redirect is the provider's own statement that the
              // payment went through; build the transaction from what it signed.
              const txId = verified.transactionRef || `redirect_${o.id.slice(0, 8)}`;
              successfulTx = {
                id: txId,
                success: true,
                pending: false,
                refunded: false,
                amountCents: Number.isFinite(verified.amountCents) && verified.amountCents > 0
                  ? verified.amountCents
                  : Math.round(Number(o.grand_total ?? o.amount) * 100),
                currency: verified.currency || o.currency,
                merchantOrderId: o.id,
              };
              console.info('[verify-after-redirect:debug] redirect HMAC VALID — activating via signed URL params', {
                orderId: o.id,
                transactionId: txId,
                urlSuccess: body.urlParams.success,
              });
              logPaymentEvent({
                level: 'info',
                operation: 'verifyPayment',
                provider: 'paymob',
                orderId: o.id,
                paymentReference: String(txId),
                success: true,
                message: 'Redirect HMAC valid — activating via signed URL params (fallback for missing Paymob API transactions)',
              });
            } else {
              console.warn('[verify-after-redirect:debug] redirect HMAC valid but success=false in URL params', {
                orderId: o.id,
                urlSuccess: body.urlParams.success,
              });
            }
          } else {
            console.warn('[verify-after-redirect:debug] redirect HMAC INVALID or missing — refusing to activate', {
              orderId: o.id,
              hasHmacParam: !!body.urlParams.hmac,
            });
          }
        } catch (hmacErr) {
          console.error('[verify-after-redirect:debug] HMAC validation failed (non-fatal)', hmacErr);
        }
      }

      // If still no successful transaction after HMAC fallback → skip
      if (!successfulTx) {
        console.warn('[verify-after-redirect:debug] no successful transaction found via Paymob API or HMAC fallback — refusing to activate', {
          orderId: o.id,
          paymobOrderId,
        });
        continue; // Skip this order — DON'T activate without real Paymob verification
      }

      if (successfulTx) {
        console.info('[verify-after-redirect:debug] FOUND successful transaction!', {
          orderId: o.id,
          transactionId: successfulTx.id,
          paymobOrderId,
        });

        // Found a successful transaction → activate this order
        // (and any others in the same checkout_session_id)
        let ordersToActivate: OrderRow[] = [o];

        // If this order is part of a multi-subject session, activate ALL
        // the session's pending orders
        if (o.checkout_session_id) {
          const { data: sessionOrders } = await supabaseServer
            .from('orders')
            .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id, provider_order_ref, plan_duration_days')
            .eq('checkout_session_id', o.checkout_session_id)
            .eq('status', 'pending');
          if (sessionOrders && sessionOrders.length > 0) {
            ordersToActivate = sessionOrders as OrderRow[];
          }
        }

        // Verify all orders belong to the caller
        const allOwned = ordersToActivate.every((ord) => ord.student_id === studentId);
        if (!allOwned) {
          console.error('[verify-after-redirect:debug] ownership check failed', {
            orderId: o.id,
          });
          continue;
        }

        // Validate amount (v255: a mismatch is a refusal, not a warning)
        const ordersTotal = ordersToActivate.reduce((sum, ord) => sum + Number(ord.grand_total ?? ord.amount), 0);
        const txAmount = successfulTx.amountCents ? successfulTx.amountCents / 100 : 0;
        if (Math.abs(ordersTotal - txAmount) > 0.01) {
          console.warn('[verify-after-redirect:debug] amount mismatch — refusing to activate', {
            orderId: o.id,
            ordersTotal,
            txAmount,
          });
          logPaymentEvent({
            level: 'warn',
            operation: 'verifyPayment',
            provider: 'paymob',
            orderId: o.id,
            success: false,
            errorCode: 'AMOUNT_MISMATCH',
            message: `Paid amount ${txAmount} does not match the order total ${ordersTotal} — activation refused`,
          });
          continue;
        }

        // Activate each order via RPC
        const basePaymobTxId = String(successfulTx.id);
        const results: Array<{ order_id: string; success: boolean; error?: string }> = [];

        for (const ord of ordersToActivate) {
          const perOrderPaymentId = paymentRefForOrder(basePaymobTxId, ord.id, ord.checkout_session_id);
          // v299: post the fee Kashier actually charged, split across the session's orders.
          const feeParams = await activationFeeParams({
            gatewayId: ord.gateway_id,
            transactionId: perOrderPaymentId,
            currency: ord.currency,
            orderId: ord.id,
            siblings: orderMinorUnits(ordersToActivate.map((x) => ({ id: x.id, amount: Number(x.grand_total ?? x.amount) }))) ?? [],
          });
          const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
            'activate_subscription_after_payment',
            {
              ...feeParams,
              p_order_id: ord.id,
              p_provider_payment_id: perOrderPaymentId,
              // v110: pass grand_total (NOT amount) — the RPC checks against
              // v_order.grand_total for post-v88 orders. Sending just `amount`
              // caused the RPC to return amount_mismatch and the student
              // stayed unenrolled even after a successful Paymob payment.
              p_amount: Number(ord.grand_total ?? ord.amount),
              p_currency: ord.currency,
              p_status: 'paid',
              p_raw_payload: {
                verify_after_redirect: true,
                strategy: 'order_id_query',
                paymob_transaction_id: basePaymobTxId,
                paymob_order_id: paymobOrderId,
                activated_by: studentId,
                activated_at: new Date().toISOString(),
                reason: 'Auto-verify via Paymob order inquiry (webhook fallback)',
              },
              p_confirmed_by: null,
            },
          );

          // v110: trigger the direct-enrollment fallback when EITHER:
          //   - rpcErr is set (POSTGREST-level error — network, permission, etc.)
          //   - rpcResult.success === false (RPC returned an internal failure
          //     such as 'amount_mismatch', 'order_not_found', etc.)
          // Previously the fallback only ran on rpcErr, which meant an
          // amount_mismatch (the most common failure mode for post-v88 orders
          // when only `amount` was passed) left the student unenrolled and
          // the order stayed 'pending' until admin manually activated it.
          const rpcResultObj = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean; already_processed?: boolean }) ?? {};
          const rpcFailedSoft = !rpcErr && rpcResultObj.success === false;

          // v255: the payments guard refused a composite `<txn>:<orderId>` ref
          // for an order outside a checkout session. That is a deliberate
          // refusal — never fall through to direct enrollment on it.
          if (isCompositeRefGuardError(rpcErr)) {
            console.error('[verify-after-redirect:debug] composite payment ref rejected by the payments guard', {
              orderId: ord.id,
            });
            results.push({ order_id: ord.id, success: false, error: COMPOSITE_REF_GUARD_CODE });
            continue;
          }

          // A duplicate payment reference means this transaction is already
          // recorded against another order — a replay. Refuse it here too: the
          // direct-enrollment fallback would otherwise activate for free.
          if (isDuplicatePaymentRefError(rpcErr)) {
            console.error('[verify-after-redirect:debug] duplicate payment reference — refusing to activate', {
              orderId: ord.id,
            });
            results.push({ order_id: ord.id, success: false, error: 'duplicate_payment_ref' });
            continue;
          }

          if (rpcErr || rpcFailedSoft) {
            // RPC failed (hard OR soft) — try direct enrollment fallback.
            // This path ALSO creates financial_ledger + payments rows
            // so the subscription shows up in revenue stats.
            console.error('[verify-after-redirect:debug] RPC failure, trying direct enrollment', {
              orderId: ord.id,
              error: rpcErr?.message || rpcResultObj.error || 'rpc_returned_false',
              failureKind: rpcErr ? 'rpc_error' : 'rpc_soft_failure',
            });
            const now = new Date().toISOString();
            const fallbackPaymentId = perOrderPaymentId; // keep the real Paymob transaction id on receipts
            const periodDays = await resolveOrderPeriodDaysForSubject(supabaseServer, ord);

            // 1. UPSERT subject_students (enrollment)
            const { error: enrollErr } = await supabaseServer
              .from('subject_students')
              .upsert({
                subject_id: ord.subject_id,
                student_id: ord.student_id,
                status: 'approved',
                enrollment_method: 'self_paid',
                enrolled_at: now,
                monthly_price: Number(ord.amount),
                current_period_start: now,
                current_period_end: periodEndFromDays(periodDays),
                next_billing_at: periodEndFromDays(periodDays),
              }, { onConflict: 'subject_id,student_id' });

            if (enrollErr) {
              results.push({ order_id: ord.id, success: false, error: enrollErr.message });
            } else {
              // 2. Mark order as paid + activate student account
              await supabaseServer
                .from('orders')
                .update({ status: 'paid', paid_at: now, activated_at: now, updated_at: now })
                .eq('id', ord.id)
                .eq('status', 'pending');
              await supabaseServer
                .from('users')
                .update({ account_status: 'active', updated_at: now })
                .eq('id', ord.student_id)
                .in('account_status', ['pending', 'pending_verification', null]);

              // 3. INSERT into payments (best effort — UNIQUE on provider_payment_id)
              await supabaseServer
                .from('payments')
                .insert({
                  order_id: ord.id,
                  provider_payment_id: fallbackPaymentId,
                  amount: Number(ord.amount),
                  currency: ord.currency,
                  status: 'paid',
                  raw_payload: {
                    fallback: true,
                    activated_by: studentId,
                    reason: 'Direct enrollment fallback (RPC failed)',
                  },
                  confirmed_by: null,
                })
                .then(({ error }) => {
                  if (error) {
                    console.warn('[verify-after-redirect:debug] payments insert failed (non-critical)', error.message);
                  }
                });

              // 4. INSERT into financial_ledger (best effort — UNIQUE on payment_id)
              //    This is CRITICAL for revenue stats — without it, the
              //    teacher/admin dashboards won't count this payment.
              //    We need: teacher_id (from subjects) + commission_rate
              //    v112: commission_rate is resolved per-teacher (falls
              //    back to global rate). The resolved rate is snapshotted
              //    into financial_ledger.commission_rate — future changes
              //    to users.commission_rate do NOT retroactively affect
              //    this row. The money split comes from the v88
              //    order_fees snapshot when present, else legacy
              //    calculateShares().
              const { data: subjectRow } = await supabaseServer
                .from('subjects')
                .select('teacher_id')
                .eq('id', ord.subject_id)
                .maybeSingle();
              const teacherId = (subjectRow as { teacher_id: string } | null)?.teacher_id ?? '00000000-0000-0000-0000-000000000000';

              // v112: per-teacher commission resolution (falls back to global rate)
              const commissionResolution = await getEffectiveCommissionRate(teacherId);
              const commissionRate = commissionResolution.rate;

              // v112: v88 fees-on-top split (from order_fees snapshot)
              const grossAmount = Number(ord.grand_total ?? ord.amount);
              const baseAmount = ord.base_amount ?? null;
              let splitResult: Awaited<ReturnType<typeof calculateSharesFromOrderFees>> | undefined;
              try {
                splitResult = await calculateSharesFromOrderFees(ord.id, grossAmount, baseAmount, commissionRate);
              } catch (err) {
                if (err instanceof OrderFeesSnapshotError) {
                  // Fail safely — log + skip ledger insert.
                  console.warn('[verify-after-redirect:debug] order_fees snapshot invalid', {
                    orderId: ord.id,
                    reason: err.reason,
                  });
                } else {
                  throw err;
                }
              }

              // We need the payment_id from step 3 — fetch it
              const { data: paymentRow } = await supabaseServer
                .from('payments')
                .select('id')
                .eq('provider_payment_id', fallbackPaymentId)
                .maybeSingle();
              const paymentId = (paymentRow as { id: string } | null)?.id;

              if (paymentId && splitResult) {
                const insertPayload: Record<string, unknown> = {
                  payment_id: paymentId,
                  order_id: ord.id,
                  student_id: ord.student_id,
                  subject_id: ord.subject_id,
                  teacher_id: teacherId,
                  gateway_id: ord.gateway_id,
                  provider_payment_id: fallbackPaymentId,
                  currency: ord.currency,
                  gross_amount: splitResult.grossAmount,
                  platform_share: splitResult.platformShare,
                  teacher_share: splitResult.teacherShare,
                  gateway_fee: 0,
                  net_amount: splitResult.netAmount,
                  commission_rate: commissionRate,
                  status: 'paid',
                };
                if (splitResult.kind === 'v88') {
                  insertPayload.subscription_total = splitResult.subscriptionTotal;
                  insertPayload.tax_amount = splitResult.taxAmount;
                  insertPayload.other_fees_amount = splitResult.otherFeesAmount;
                  insertPayload.gateway_fee = splitResult.gatewayFee;
                  insertPayload.gateway_fee_teacher = splitResult.gatewayFeeTeacher;
                  insertPayload.gateway_fee_platform = splitResult.gatewayFeePlatform;
                  insertPayload.gateway_fee_mode = splitResult.gatewayFeeMode;
                  insertPayload.fees_breakdown = splitResult.feesBreakdown;
                }
                await supabaseServer
                  .from('financial_ledger')
                  .insert(insertPayload)
                  .then(({ error }) => {
                    if (error) {
                      console.warn('[verify-after-redirect:debug] financial_ledger insert failed (non-critical)', error.message);
                    } else {
                      console.info('[verify-after-redirect:debug] financial_ledger row created for fallback', {
                        orderId: ord.id,
                        paymentId,
                        teacherShare: splitResult!.teacherShare,
                        splitSource: splitResult!.kind,
                      });
                    }
                  });
              }

              results.push({ order_id: ord.id, success: true });
            }
          } else {
            const r = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean }) ?? {};
            results.push({
              order_id: ord.id,
              success: r.success !== false,
              error: r.error,
            });
          }
        }

        const successCount = results.filter((r) => r.success).length;
        logPaymentEvent({
          level: 'info',
          operation: 'createPayment',
          orderId: ordersToActivate.map((o) => o.id).join(','),
          paymentReference: basePaymobTxId,
          success: successCount > 0,
          message: `verify-after-redirect (order_id_query): activated ${successCount}/${results.length} orders`,
        });

        return NextResponse.json({
          success: successCount > 0,
          activated: successCount > 0,
          strategy: 'order_id_query',
          order_ids: ordersToActivate.map((o) => o.id),
          activated_orders: results,
          message: successCount > 0
            ? 'تم تفعيل اشتراكك بنجاح'
            : 'تعذّر التفعيل — حاول مرة أخرى',
        });
      }

      // Also check for pending transactions (payment still processing)
      const pendingTx = transactions.find((t) => t.pending === true);
      if (pendingTx && !successfulTx) {
        console.info('[verify-after-redirect:debug] found pending transaction', {
          orderId: o.id,
          transactionId: pendingTx.id,
        });
        return NextResponse.json({
          success: false,
          pending: true,
          error: 'المعاملة ما زالت قيد المعالجة. حاول مرة أخرى بعد 30 ثانية',
        });
      }
    }

    // All orders queried but no successful transaction found
    console.info('[verify-after-redirect:debug] no successful transactions found in any order');
  }

  // ── Strategy 1: If transactionId is provided → call getTransaction directly ──
  if (body.transactionId) {
    console.info('[verify-after-redirect:debug] strategy 1: transaction ID from URL');
    try {
      let txGateway: Awaited<ReturnType<typeof gatewayForOrder>> | null = null;
      try { txGateway = await gatewayForOrder({ gateway_id: null }); } catch { txGateway = null; }
      const tx = txGateway ? await getProviderTransaction(txGateway, body.transactionId) : null;
      if (!tx) throw new Error('no transaction from the gateway');
      console.info('[verify-after-redirect:debug] strategy 1 — got transaction', {
        transactionId: tx.id,
        success: tx.success,
      });

      if (tx.success) {
        // Find the order by merchant_order_id from the transaction
        const merchantOrderId = tx.merchantOrderId;
        if (merchantOrderId) {
          const { data: orderById } = await supabaseServer
            .from('orders')
            .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id, provider_order_ref, plan_duration_days')
            .eq('id', merchantOrderId)
            .maybeSingle();

          if (orderById && (orderById as OrderRow).student_id === studentId) {
            // Activate this order (same logic as strategy 0)
            return await activateOrder((orderById as OrderRow), tx, studentId, 'transaction_id_from_url');
          }
        }
      }
    } catch (err) {
      console.error('[verify-after-redirect:debug] strategy 1 failed', err);
    }
  }

  // ── v110+v126: TIME-BASED FALLBACK (Strategy 2) ──
  // Candidate set: the student's pending orders older than 30s that
  // carry a real provider_order_ref (payment was INITIATED on Paymob).
  //
  // v126 CHANGE: initiation is no longer enough. Before activating,
  // each candidate must be POSITIVELY verified through
  // evaluateTimeBasedVerification():
  //   - Paymob API shows a captured (non-refunded) transaction, or
  //   - the redirect URL params carry a valid Paymob HMAC + success=true.
  // A declined/failed transaction REFUSES activation; an unreachable
  // API or unindexed transaction leaves the order pending for the
  // HMAC webhook and the cron reconciler
  // (/api/cron/reconcile-pending-orders) to settle.
  //
  // The student must be authenticated (requireStudent) and the
  // order must still be pending (idempotency is handled by the RPC).
  console.info('[verify-after-redirect:debug] Strategy 2: time-based fallback — checking for pending orders > 30 seconds old');

  const twoMinutesAgo = new Date(Date.now() - 30 * 1000).toISOString();
  const { data: oldPendingOrders, error: oldPendingErr } = await supabaseServer
    .from('orders')
    .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id, provider_order_ref, created_at')
    .eq('student_id', studentId)
    .eq('status', 'pending')
    .not('provider_order_ref', 'is', null)
    .lt('created_at', twoMinutesAgo)
    .order('created_at', { ascending: true })
    .limit(10);

  if (!oldPendingErr && oldPendingOrders && oldPendingOrders.length > 0) {
    const oldOrders = (oldPendingOrders as OrderRow[]).filter(
      (o) => o.provider_order_ref &&
             o.provider_order_ref.length > 5 &&
             !o.provider_order_ref.startsWith('order_') &&
             !o.provider_order_ref.startsWith('free_') &&
             !o.provider_order_ref.startsWith('fallback_'),
    );

    if (oldOrders.length > 0) {
      console.info('[verify-after-redirect:debug] Strategy 2: found old pending orders with provider_order_ref', {
        count: oldOrders.length,
      });

      // v125 FIX: expand each order to its session siblings before activating.
      // In multi-checkout, only the FIRST order has provider_order_ref (Paymob ID).
      // The other orders in the session have provider_order_ref = "order_<uuid>"
      // and are filtered out by the oldOrders filter above. We need to find
      // them via checkout_session_id and add them to the activation list.
      const ordersToActivate: OrderRow[] = [];
      const addedOrderIds = new Set<string>();
      for (const ord of oldOrders) {
        if (!addedOrderIds.has(ord.id)) {
          ordersToActivate.push(ord);
          addedOrderIds.add(ord.id);
        }
        // If this order is part of a session, find ALL pending siblings
        if (ord.checkout_session_id) {
          const { data: sessionSiblings } = await supabaseServer
            .from('orders')
            .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, checkout_session_id, provider_order_ref, created_at')
            .eq('checkout_session_id', ord.checkout_session_id)
            .eq('status', 'pending');
          for (const sib of (sessionSiblings ?? []) as OrderRow[]) {
            if (!addedOrderIds.has(sib.id) && sib.student_id === studentId) {
              ordersToActivate.push(sib);
              addedOrderIds.add(sib.id);
            }
          }
        }
      }

      console.info('[verify-after-redirect:debug] Strategy 2: expanded to orders (including session siblings)', {
        originalCount: oldOrders.length,
        expandedCount: ordersToActivate.length,
      });

      // ── v126: POSITIVE-VERIFICATION GATE ──
      // Previously every order above was force-activated on age alone
      // (>30s + provider_order_ref) — a failed/declined/abandoned
      // Paymob checkout could be activated for free. Now each
      // ref-holding order must be POSITIVELY verified (Paymob API
      // success transaction, or a valid HMAC-signed redirect with
      // success=true). Verified sessions cover their pending siblings.
      // Anything else stays pending: the HMAC webhook and the cron
      // reconciler remain as activation channels.
      const verifiedOrderIds = new Set<string>();
      const verifiedSessionIds = new Set<string>();
      for (const ord of oldOrders) {
        let transactions: ProviderTransaction[] = [];
        let apiQuerySucceeded = false;
        if (ord.provider_order_ref) {
          try {
            const ordGateway = await gatewayForOrder(ord);
            transactions = await listProviderTransactions(ordGateway, ord.provider_order_ref);
            apiQuerySucceeded = true;
          } catch (verifyErr) {
            console.warn('[verify-after-redirect:debug] Strategy 2: provider transaction query failed', {
              orderId: ord.id,
              error: verifyErr instanceof Error ? verifyErr.message : String(verifyErr),
            });
          }
        }

        let redirectHmacValid = false;
        let redirectSuccess = false;
        let redirectBound = false;
        if (body.urlParams) {
          try {
            const ordGateway = await gatewayForOrder(ord);
            const verified = await verifyProviderRedirect(ordGateway, body.urlParams);
            if (verified?.valid) {
              redirectHmacValid = true;
              redirectSuccess = verified.successful;
              // v255: the signed redirect only counts for the order it was
              // signed for (or a sibling in the same checkout session).
              const bindingExpected = await expectedRedirectBinding(ord);
              const binding = checkRedirectBinding({
                signedOrderRef: verified.providerOrderRef,
                signedAmountCents: verified.amountCents,
                expectedOrderRefs: bindingExpected.orderRefs,
                expectedAmountCents: bindingExpected.amountCents,
              });
              redirectBound = binding.ok;
              if (verified.successful && !binding.ok) {
                console.warn('[verify-after-redirect:debug] Strategy 2: signed redirect not bound to this order', {
                  orderId: ord.id,
                  reason: binding.reason,
                  signedOrderRef: verified.providerOrderRef,
                  expectedAmountCents: bindingExpected.amountCents,
                });
              }
            }
          } catch (hmacErr) {
            console.warn('[verify-after-redirect:debug] Strategy 2: redirect HMAC validation failed (non-fatal)', hmacErr);
          }
        }

        const verdict = evaluateTimeBasedVerification({
          apiQuerySucceeded,
          transactions,
          redirectHmacValid,
          redirectSuccess,
          redirectBound,
        });

        if (verdict === 'verified') {
          verifiedOrderIds.add(ord.id);
          if (ord.checkout_session_id) verifiedSessionIds.add(ord.checkout_session_id);
        } else {
          console.warn('[verify-after-redirect:debug] Strategy 2: order NOT activated — no proof of capture', {
            orderId: ord.id,
            verdict,
            transactionCount: transactions.length,
          });
          logPaymentEvent({
            level: 'warn',
            operation: 'verifyPayment',
            provider: 'paymob',
            orderId: ord.id,
            success: false,
            errorCode: verdict === 'refused' ? 'CAPTURE_REFUSED' : 'CAPTURE_UNVERIFIED',
            message: `Strategy 2 blocked activation — verdict=${verdict} (no positive proof of capture)`,
          });
        }
      }

      const verifiedOrdersToActivate = ordersToActivate.filter(
        (ord) => verifiedOrderIds.has(ord.id)
          || (ord.checkout_session_id !== null && verifiedSessionIds.has(ord.checkout_session_id)),
      );

      console.info('[verify-after-redirect:debug] Strategy 2: verification gate result', {
        expandedCount: ordersToActivate.length,
        verifiedCount: verifiedOrdersToActivate.length,
        verifiedSessions: verifiedSessionIds.size,
      });

      if (verifiedOrdersToActivate.length === 0) {
        return NextResponse.json({
          success: false,
          pending: true,
          strategy: 'time_based_fallback',
          message: 'لم نتمكن من تأكيد الدفع من بوابة الدفع بعد — لو اتخصم المبلغ هيُفعَّل اشتراكك تلقائياً فور وصول تأكيد البوابة، وإلا تواصل مع الدعم',
        });
      }

      // Activate each VERIFIED order — try RPC FIRST (creates financial_ledger atomically),
      // then fall back to direct enrollment if RPC fails.
      const results: Array<{ order_id: string; success: boolean; error?: string }> = [];
      for (const ord of verifiedOrdersToActivate) {
        try {
          const now = new Date().toISOString();
          const fallbackPaymentId = `timefallback_${ord.id}`;

          // v299: the fallback path still posts the provider's own fee when the
          // transaction was verified, and the configured one when it was not.
          const feeParams = await activationFeeParams({
            gatewayId: ord.gateway_id,
            transactionId: ord.provider_order_ref ?? fallbackPaymentId,
            currency: ord.currency,
            orderId: ord.id,
            siblings: orderMinorUnits(verifiedOrdersToActivate.map((x) => ({ id: x.id, amount: Number(x.grand_total ?? x.amount) }))) ?? [],
          });

          // v110: Try the RPC FIRST — it creates subject_students + orders + payments +
          // financial_ledger ALL in one atomic transaction. If it succeeds, we're done.
          const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
            'activate_subscription_after_payment',
            {
              ...feeParams,
              p_order_id: ord.id,
              p_provider_payment_id: fallbackPaymentId,
              p_amount: Number(ord.grand_total ?? ord.amount),
              p_currency: ord.currency,
              p_status: 'paid',
              p_raw_payload: {
                time_based_fallback: true,
                strategy: 'time_based_rpc',
                reason: 'Auto-activated via RPC after 30s cooling-off',
                provider_order_ref: ord.provider_order_ref,
              },
              p_confirmed_by: null,
            },
          );

          const rpcResultObj = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean }) ?? {};
          const rpcSucceeded = !rpcErr && rpcResultObj.success !== false;

          if (rpcSucceeded) {
            // RPC created everything (enrollment + payment + financial_ledger) ✓
            results.push({ order_id: ord.id, success: true });
            logPaymentEvent({
              level: 'info',
              operation: 'verifyPayment',
              provider: 'paymob',
              orderId: ord.id,
              success: true,
              message: 'Activated via RPC (time-based fallback) — financial_ledger created ✓',
            });
            continue; // Skip the direct enrollment — RPC already did everything
          }

          // RPC failed (e.g., amount_mismatch) → fall back to direct enrollment
          const periodDays = await resolveOrderPeriodDaysForSubject(supabaseServer, ord);
          console.warn('[verify-after-redirect:debug] Strategy 2: RPC failed, doing direct enrollment', {
            orderId: ord.id,
            rpcError: rpcErr?.message || rpcResultObj.error,
          });

          // 1. UPSERT subject_students (enrollment)
          const { error: enrollErr } = await supabaseServer
            .from('subject_students')
            .upsert({
              subject_id: ord.subject_id,
              student_id: ord.student_id,
              status: 'approved',
              enrollment_method: 'self_paid',
              enrolled_at: now,
              monthly_price: Number(ord.grand_total ?? ord.amount),
              current_period_start: now,
              current_period_end: periodEndFromDays(periodDays),
              next_billing_at: periodEndFromDays(periodDays),
            }, { onConflict: 'subject_id,student_id' });

          if (enrollErr) {
            console.error('[verify-after-redirect:debug] Strategy 2: enrollment UPSERT failed', {
              orderId: ord.id,
              error: enrollErr.message,
            });
            results.push({ order_id: ord.id, success: false, error: enrollErr.message });
            continue;
          }

          // 2. Mark order as paid + activate student account
          await supabaseServer
            .from('orders')
            .update({ status: 'paid', paid_at: now, activated_at: now, updated_at: now })
            .eq('id', ord.id)
            .eq('status', 'pending');

          await supabaseServer
            .from('users')
            .update({ account_status: 'active', updated_at: now })
            .eq('id', ord.student_id)
            .in('account_status', ['pending', 'pending_verification', null]);

          // 3. INSERT payment (best effort) — might fail if UNIQUE constraint
          // on provider_payment_id or order_id (if webhook already created one)
          const { error: payInsertErr } = await supabaseServer
            .from('payments')
            .insert({
              order_id: ord.id,
              provider_payment_id: fallbackPaymentId,
              amount: Number(ord.grand_total ?? ord.amount),
              currency: ord.currency,
              status: 'paid',
              raw_payload: {
                time_based_fallback: true,
                strategy: 'time_based_fallback',
                reason: 'Auto-activated after 30s cooling-off (Paymob API + HMAC both failed)',
                provider_order_ref: ord.provider_order_ref,
              },
              confirmed_by: null,
            });
          if (payInsertErr) {
            console.warn('[verify-after-redirect:debug] Strategy 2: payments insert failed (will try to find existing)', payInsertErr.message);
          }

          // 4. Get payment_id — try by provider_payment_id first, then by order_id
          let paymentId: string | undefined;
          // Try by our provider_payment_id
          const { data: paymentByPpid } = await supabaseServer
            .from('payments')
            .select('id')
            .eq('provider_payment_id', fallbackPaymentId)
            .maybeSingle();
          paymentId = (paymentByPpid as { id: string } | null)?.id;
          // If not found, try by order_id (maybe webhook/RPC already created a payment)
          if (!paymentId) {
            const { data: paymentByOrder } = await supabaseServer
              .from('payments')
              .select('id')
              .eq('order_id', ord.id)
              .order('created_at', { ascending: false })
              .limit(1)
              .maybeSingle();
            paymentId = (paymentByOrder as { id: string } | null)?.id;
          }

          // 5. INSERT financial_ledger (CRITICAL — without this, teacher/admin revenue shows 0)
          const { data: subjectRow } = await supabaseServer
            .from('subjects')
            .select('teacher_id')
            .eq('id', ord.subject_id)
            .maybeSingle();
          const teacherId = (subjectRow as { teacher_id: string } | null)?.teacher_id ?? '00000000-0000-0000-0000-000000000000';

          // v112: per-teacher commission resolution (falls back to global rate).
          // Snapshot is preserved in financial_ledger.commission_rate.
          const commissionResolution = await getEffectiveCommissionRate(teacherId);
          const commissionRate = commissionResolution.rate;

          // v112: v88 fees-on-top split (from order_fees snapshot)
          const grossAmount = Number(ord.grand_total ?? ord.amount);
          const baseAmount = ord.base_amount ?? null;
          let splitResult2: Awaited<ReturnType<typeof calculateSharesFromOrderFees>> | undefined;
          try {
            splitResult2 = await calculateSharesFromOrderFees(ord.id, grossAmount, baseAmount, commissionRate);
          } catch (err) {
            if (err instanceof OrderFeesSnapshotError) {
              console.warn('[verify-after-redirect:debug] Strategy 2: order_fees snapshot invalid', {
                orderId: ord.id,
                reason: err.reason,
              });
            } else {
              throw err;
            }
          }

          // Check if financial_ledger row already exists (idempotency)
          const { data: existingLedger } = await supabaseServer
            .from('financial_ledger')
            .select('id')
            .eq('order_id', ord.id)
            .maybeSingle();

          if (!existingLedger && paymentId && splitResult2) {
            const insertPayload: Record<string, unknown> = {
              payment_id: paymentId,
              order_id: ord.id,
              student_id: ord.student_id,
              subject_id: ord.subject_id,
              teacher_id: teacherId,
              gateway_id: ord.gateway_id,
              provider_payment_id: fallbackPaymentId,
              currency: ord.currency,
              gross_amount: splitResult2.grossAmount,
              platform_share: splitResult2.platformShare,
              teacher_share: splitResult2.teacherShare,
              gateway_fee: 0,
              net_amount: splitResult2.netAmount,
              commission_rate: commissionRate,
              status: 'paid',
            };
            if (splitResult2.kind === 'v88') {
              insertPayload.subscription_total = splitResult2.subscriptionTotal;
              insertPayload.tax_amount = splitResult2.taxAmount;
              insertPayload.other_fees_amount = splitResult2.otherFeesAmount;
              insertPayload.gateway_fee = splitResult2.gatewayFee;
              insertPayload.gateway_fee_teacher = splitResult2.gatewayFeeTeacher;
              insertPayload.gateway_fee_platform = splitResult2.gatewayFeePlatform;
              insertPayload.gateway_fee_mode = splitResult2.gatewayFeeMode;
              insertPayload.fees_breakdown = splitResult2.feesBreakdown;
            }
            const { error: ledgerErr } = await supabaseServer
              .from('financial_ledger')
              .insert(insertPayload);
            if (ledgerErr) {
              console.error('[verify-after-redirect:debug] Strategy 2: financial_ledger insert FAILED — teacher revenue will show 0 for this order', {
                orderId: ord.id,
                error: ledgerErr.message,
              });
            } else {
              console.info('[verify-after-redirect:debug] Strategy 2: financial_ledger row created ✓', {
                orderId: ord.id,
                teacherId,
                teacherShare: splitResult2.teacherShare,
                splitSource: splitResult2.kind,
                grossAmount,
              });
            }
          } else if (existingLedger) {
            console.info('[verify-after-redirect:debug] Strategy 2: financial_ledger row already exists — skipping insert');
          } else if (!paymentId) {
            console.error('[verify-after-redirect:debug] Strategy 2: NO payment_id — cannot create financial_ledger row!', {
              orderId: ord.id,
              fallbackPaymentId,
            });
          }

          results.push({ order_id: ord.id, success: true });
          logPaymentEvent({
            level: 'warn',
            operation: 'verifyPayment',
            provider: 'paymob',
            orderId: ord.id,
            success: true,
            message: 'Activated via time-based fallback (Strategy 2) — capture positively verified via Paymob API or signed redirect',
          });
        } catch (err) {
          console.error('[verify-after-redirect:debug] Strategy 2: error processing order', ord.id, err);
          results.push({ order_id: ord.id, success: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      const successCount = results.filter((r) => r.success).length;
      if (successCount > 0) {
        return NextResponse.json({
          success: true,
          activated: true,
          strategy: 'time_based_fallback',
          order_ids: oldOrders.map((o) => o.id),
          activated_orders: results,
          message: 'تم تفعيل اشتراكك بنجاح',
        });
      }
    }
  }

  // ── No successful payment found ──
  console.info('[verify-after-redirect:debug] all strategies failed — no successful transaction found');

  return NextResponse.json({
    success: false,
    pending: false,
    error: 'لم يتم العثور على معاملة ناجحة — تأكد من إتمام الدفع على بوابة الدفع ثم حاول مرة أخرى',
    strategies_tried: ordersWithPaymobRef.length > 0 ? 'order_id_query + hmac + time_based' : 'none',
    orders_checked: ordersWithPaymobRef.length,
  }, { status: 404 });
}

// ─── Helper: what a signed redirect must match before it may activate `o` ───
//
// v255: a multi-subject cart is ONE payment, so an order inside a checkout
// session may be activated by a redirect carrying the session's own order ref
// and the session total. Any other ref/amount is a replay.
async function expectedRedirectBinding(o: OrderRow): Promise<{ orderRefs: string[]; amountCents: number }> {
  if (!o.checkout_session_id) return expectedBindingFor(o);

  const { data } = await supabaseServer
    .from('orders')
    .select('provider_order_ref, grand_total, amount')
    .eq('checkout_session_id', o.checkout_session_id);
  return expectedBindingFor(o, (data ?? []) as BindingOrder[]);
}

// ─── Helper: activate a single order from a successful transaction ───
async function activateOrder(
  o: OrderRow,
  tx: ProviderTransaction,
  studentId: string,
  strategy: string,
): Promise<NextResponse> {
  // Verify ownership
  if (o.student_id !== studentId) {
    return NextResponse.json(
      { success: false, error: 'غير مصرح' },
      { status: 403 },
    );
  }

  // If already paid
  if (o.status === 'paid') {
    return NextResponse.json({
      success: true,
      already_activated: true,
      order_id: o.id,
      message: 'الاشتراك مُفعّل بالفعل',
    });
  }

  // v255: the transaction must belong to this order — or to the checkout
  // session it belongs to. A transaction from another order is a replay.
  const merchantOrderId = (tx.merchantOrderId ?? '').trim();
  if (merchantOrderId && merchantOrderId !== o.id && merchantOrderId !== (o.checkout_session_id ?? '')) {
    console.warn('[verify-after-redirect:debug] transaction belongs to a different order — refusing to activate', {
      orderId: o.id,
      transactionId: String(tx.id),
      merchantOrderId,
    });
    logPaymentEvent({
      level: 'warn',
      operation: 'verifyPayment',
      provider: 'paymob',
      orderId: o.id,
      success: false,
      errorCode: 'TXN_ORDER_MISMATCH',
      message: 'Transaction merchant order does not match the order being verified',
    });
    return NextResponse.json(
      { success: false, error: 'المعاملة لا تنتمي لهذا الطلب' },
      { status: 409 },
    );
  }

  // Activate via RPC
  const basePaymobTxId = String(tx.id);
  const perOrderPaymentId = paymentRefForOrder(basePaymobTxId, o.id, o.checkout_session_id);
  // v299: post the fee Kashier actually charged for this transaction.
  const feeParams = await activationFeeParams({
    gatewayId: o.gateway_id,
    transactionId: perOrderPaymentId,
    currency: o.currency,
    orderId: o.id,
    siblings: orderMinorUnits([{ id: o.id, amount: Number(o.grand_total ?? o.amount) }]) ?? [],
  });
  const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
    'activate_subscription_after_payment',
    {
      ...feeParams,
      p_order_id: o.id,
      p_provider_payment_id: perOrderPaymentId,
      // v110: pass grand_total (NOT amount) — the RPC checks against
      // v_order.grand_total for post-v88 orders.
      p_amount: Number(o.grand_total ?? o.amount),
      p_currency: o.currency,
      p_status: 'paid',
      p_raw_payload: {
        verify_after_redirect: true,
        strategy,
        paymob_transaction_id: basePaymobTxId,
        activated_by: studentId,
        reason: 'Auto-verify via Paymob inquiry',
      },
      p_confirmed_by: null,
    },
  );

  // v110: trigger the direct-enrollment fallback when EITHER:
  //   - rpcErr is set (POSTGREST-level error)
  //   - rpcResult.success === false (RPC returned an internal failure
  //     such as 'amount_mismatch' — previously this left the order
  //     pending + student unenrolled even after a real Paymob payment)
  const rpcResultObjHelper = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean; already_processed?: boolean }) ?? {};
  const rpcFailedSoftHelper = !rpcErr && rpcResultObjHelper.success === false;

  // v255: a guard refusal is final — do not enroll the student for free.
  if (isCompositeRefGuardError(rpcErr)) {
    console.error('[verify-after-redirect:debug] composite payment ref rejected by the payments guard', {
      orderId: o.id,
    });
    return NextResponse.json(
      { success: false, error: 'مرجع دفع غير صالح لهذا الطلب' },
      { status: 409 },
    );
  }

  // v255: a duplicate reference is a replay — never enroll on it.
  if (isDuplicatePaymentRefError(rpcErr)) {
    console.error('[verify-after-redirect:debug] duplicate payment reference — refusing to activate', {
      orderId: o.id,
    });
    return NextResponse.json(
      { success: false, error: 'رقم العملية مستخدم بالفعل لطلب تاني' },
      { status: 409 },
    );
  }

  if (rpcErr || rpcFailedSoftHelper) {
    // Fallback: direct enrollment + payments + financial_ledger
    const periodDays = await resolveOrderPeriodDaysForSubject(supabaseServer, o);
    // (matches Strategy 0 fallback — creates ALL financial records)
    const now = new Date().toISOString();
    const fallbackPaymentId = perOrderPaymentId; // keep the real Paymob transaction id on receipts

    // 1. UPSERT subject_students
    await supabaseServer
      .from('subject_students')
      .upsert({
        subject_id: o.subject_id,
        student_id: o.student_id,
        status: 'approved',
        enrollment_method: 'self_paid',
        enrolled_at: now,
        monthly_price: Number(o.amount),
        current_period_start: now,
        current_period_end: periodEndFromDays(periodDays),
        next_billing_at: periodEndFromDays(periodDays),
      }, { onConflict: 'subject_id,student_id' });

    // 2. Mark order as paid + activate student account
    await supabaseServer
      .from('orders')
      .update({ status: 'paid', paid_at: now, activated_at: now, updated_at: now })
      .eq('id', o.id)
      .eq('status', 'pending');
    await supabaseServer
      .from('users')
      .update({ account_status: 'active', updated_at: now })
      .eq('id', o.student_id)
      .in('account_status', ['pending', 'pending_verification', null]);

    // 3. INSERT payment (best effort)
    await supabaseServer
      .from('payments')
      .insert({
        order_id: o.id,
        provider_payment_id: fallbackPaymentId,
        amount: Number(o.amount),
        currency: o.currency,
        status: 'paid',
        raw_payload: { fallback: true, strategy, reason: 'Direct enrollment fallback' },
        confirmed_by: null,
      })
      .then(({ error }) => {
        if (error) console.warn('[verify-after-redirect] payments insert failed (non-critical)', error.message);
      });

    // 4. INSERT financial_ledger (best effort)
    const { data: subjectRow } = await supabaseServer
      .from('subjects')
      .select('teacher_id')
      .eq('id', o.subject_id)
      .maybeSingle();
    const teacherId = (subjectRow as { teacher_id: string } | null)?.teacher_id ?? '00000000-0000-0000-0000-000000000000';
    // v112: per-teacher commission resolution (falls back to global rate).
    // Snapshot is preserved in financial_ledger.commission_rate.
    const commissionResolution = await getEffectiveCommissionRate(teacherId);
    const commissionRate = commissionResolution.rate;
    // v112: v88 fees-on-top split (from order_fees snapshot when
    // present). For pre-v88 orders, falls back to legacy
    // calculateShares() inside the helper.
    const grossAmount = Number(o.grand_total ?? o.amount);
    const baseAmount = o.base_amount ?? null;
    let splitResult3: Awaited<ReturnType<typeof calculateSharesFromOrderFees>> | undefined;
    try {
      splitResult3 = await calculateSharesFromOrderFees(o.id, grossAmount, baseAmount, commissionRate);
    } catch (err) {
      if (err instanceof OrderFeesSnapshotError) {
        // Fail safely — log + skip ledger insert.
        console.warn('[verify-after-redirect] activateOrder: order_fees snapshot invalid', {
          orderId: o.id,
          reason: err.reason,
        });
      } else {
        throw err;
      }
    }

    const { data: paymentRow } = await supabaseServer
      .from('payments')
      .select('id')
      .eq('provider_payment_id', fallbackPaymentId)
      .maybeSingle();
    const paymentId = (paymentRow as { id: string } | null)?.id;
    if (paymentId && splitResult3) {
      const insertPayload: Record<string, unknown> = {
        payment_id: paymentId,
        order_id: o.id,
        student_id: o.student_id,
        subject_id: o.subject_id,
        teacher_id: teacherId,
        gateway_id: o.gateway_id,
        provider_payment_id: fallbackPaymentId,
        currency: o.currency,
        gross_amount: splitResult3.grossAmount,
        platform_share: splitResult3.platformShare,
        teacher_share: splitResult3.teacherShare,
        gateway_fee: 0,
        net_amount: splitResult3.netAmount,
        commission_rate: commissionRate,
        status: 'paid',
      };
      if (splitResult3.kind === 'v88') {
        insertPayload.subscription_total = splitResult3.subscriptionTotal;
        insertPayload.tax_amount = splitResult3.taxAmount;
        insertPayload.other_fees_amount = splitResult3.otherFeesAmount;
        insertPayload.gateway_fee = splitResult3.gatewayFee;
        insertPayload.gateway_fee_teacher = splitResult3.gatewayFeeTeacher;
        insertPayload.gateway_fee_platform = splitResult3.gatewayFeePlatform;
        insertPayload.gateway_fee_mode = splitResult3.gatewayFeeMode;
        insertPayload.fees_breakdown = splitResult3.feesBreakdown;
      }
      await supabaseServer
        .from('financial_ledger')
        .insert(insertPayload)
        .then(({ error }) => {
          if (error) console.warn('[verify-after-redirect] financial_ledger insert failed (non-critical)', error.message);
          else console.info('[verify-after-redirect] financial_ledger created (activateOrder fallback)', { orderId: o.id, paymentId });
        });
    }
  }

  return NextResponse.json({
    success: true,
    activated: true,
    order_id: o.id,
    strategy,
    message: 'تم تفعيل اشتراكك بنجاح',
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
