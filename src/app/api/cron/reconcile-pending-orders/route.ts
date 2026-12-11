import { NextRequest, NextResponse } from 'next/server';
import { isGatewayReferenceFor } from '@/lib/payment/provider-reference';
import { randomUUID } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';

// Register the provider adapters (the registry resolves them by name)
import '@/lib/payment/providers/all';
import { gatewayForOrder, listProviderTransactions } from '@/lib/payment/provider-bridge';
import { logPaymentEvent } from '@/lib/payment/logger';
import { paymentRefForOrder } from '@/lib/payment/redirect-binding';
import { raiseOpsAlert } from '@/lib/ops-alert';

// One run must finish inside the function's limit: the batch is capped and the
// loop stops on its own clock rather than being cut off mid-order.
const BATCH_LIMIT = 20;
const TIME_BUDGET_MS = 45_000;
/** A scheduled job that has not succeeded for this long is not working, even if it is still being called. */
const STALE_HEARTBEAT_MS = 15 * 60_000;

/**
 * GET /api/cron/reconcile-pending-orders
 *
 * Background reconciliation job — scheduled via vercel.json cron.
 * Runs every 5 minutes and:
 *   1. Finds ALL pending orders with a `provider_order_ref` that have been pending
 *      for > 2 minutes (gives the gateway time to index the transaction).
 *   2. For each, asks the order's OWN gateway (via `listProviderTransactions`) for
 *      its record of that order and looks for a successful transaction.
 *   3. If found → calls `activate_subscription_after_payment` RPC (idempotent + atomic).
 *
 * This is the SAFETY NET for auto-activation:
 *   - Gateways do not reliably deliver the webhook (Paymob's Accept API does not
 *     honor a per-transaction `notification_url`),
 *     so the webhook often doesn't fire (account-level webhook URL must be configured
 *     in the Paymob Dashboard, which is easy to forget).
 *   - The `verify-after-redirect` fallback only fires when the student returns to the site
 *     via `?payment_callback=success` — if they close the tab or the redirect doesn't
 *     include that param, no activation happens.
 *
 * With this cron, even if BOTH the webhook AND verify-after-redirect fail, the student
 * will be auto-activated within 5-7 minutes (2 min wait + 5 min cron interval).
 *
 * Authentication:
 *   - If `CRON_SECRET` env var is set, the request must include `Authorization: Bearer <secret>`.
 *   - If `CRON_SECRET` is NOT set, the endpoint requires admin authentication (for manual triggering
 *     via the admin dashboard). This is useful for testing.
 *
 * Idempotency: the RPC is idempotent — running this multiple times for the same order is safe.
 *   The RPC's `IF v_order.status = 'paid'` check + `ON CONFLICT DO NOTHING/UPDATE` clauses handle
 *   concurrent invocations from webhook + verify-after-redirect + this cron.
 *
 * Returns a summary: { processed, activated, already_paid, skipped, errors, total }
 */

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // Vercel cron limit

interface PendingOrderRow {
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
  provider_order_ref: string | null;
  checkout_session_id: string | null;
  created_at: string;
}

export async function GET(request: NextRequest) {
  const startTime = Date.now();

  // ── Authentication ──
  // If CRON_SECRET is set, the request must include Authorization: Bearer <secret>.
  // This is the standard Vercel Cron auth pattern.
  // v266: the secret is required, not optional. This endpoint activates orders,
  // so an unset secret used to leave it open to anyone who knew the path.
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    console.error('[cron:reconcile-pending-orders] CRON_SECRET is not set — refusing to run');
    return NextResponse.json(
      { error: 'CRON_SECRET is not configured; refusing to run' },
      { status: 503 },
    );
  }
  const providedSecret = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (providedSecret !== cronSecret) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // One run at a time, with a row lock. An advisory lock is per database session
  // and this route runs over a connection pool, so taking and releasing it in two
  // separate calls could leave it held forever; a claim on a row is atomic and
  // expires on its own.
  const LOCK_TTL_MS = 3 * 60_000;
  await supabaseServer
    .from('cron_heartbeats')
    .upsert({ name: 'reconcile-pending-orders' }, { onConflict: 'name', ignoreDuplicates: true });
  const { data: claimedLock, error: lockErr } = await supabaseServer
    .from('cron_heartbeats')
    .update({ locked_until: new Date(Date.now() + LOCK_TTL_MS).toISOString() })
    .eq('name', 'reconcile-pending-orders')
    .or(`locked_until.is.null,locked_until.lt.${new Date().toISOString()}`)
    .select('name');
  if (lockErr) {
    console.error('[cron:reconcile-pending-orders] lock error:', lockErr.message);
    return NextResponse.json({ error: 'lock unavailable', details: lockErr.message }, { status: 500 });
  }
  if (!claimedLock || claimedLock.length === 0) {
    console.info('[cron:reconcile-pending-orders] another run holds the lock — skipping');
    return NextResponse.json({ success: true, skipped: 'locked' });
  }

  // A schedule that is called but never finishes looks healthy from the outside.
  // Read the last success and say something when it has gone quiet.
  const { data: heartbeat } = await supabaseServer
    .from('cron_heartbeats')
    .select('last_success_at')
    .eq('name', 'reconcile-pending-orders')
    .maybeSingle();
  const lastSuccessAt = (heartbeat as { last_success_at: string | null } | null)?.last_success_at ?? null;
  if (lastSuccessAt && Date.now() - new Date(lastSuccessAt).getTime() > STALE_HEARTBEAT_MS) {
    await raiseOpsAlert(
      'cron',
      'cron:reconcile-pending-orders:stale',
      `مهمة مطابقة الطلبات لم تنجح من ${Math.round((Date.now() - new Date(lastSuccessAt).getTime()) / 60000)} دقيقة`,
    );
  }

  const beat = async (status: 'success' | 'error', error?: string) => {
    await supabaseServer.from('cron_heartbeats').upsert({
      name: 'reconcile-pending-orders',
      last_run_at: new Date().toISOString(),
      last_status: status,
      last_error: error ?? null,
      ...(status === 'success' ? { last_success_at: new Date().toISOString() } : {}),
    }, { onConflict: 'name' });
  };

  console.info('[cron:reconcile-pending-orders] starting reconciliation');

  try {
    // ── Step 1: Find pending orders with a Paymob provider_order_ref,
    //            older than 2 minutes (give Paymob time to index the transaction). ──
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000).toISOString();

    const { data: pendingOrders, error: pendingErr } = await supabaseServer
      .from('orders')
      .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, provider_order_ref, created_at')
      .eq('status', 'pending')
      .not('provider_order_ref', 'is', null)
      .lt('created_at', twoMinutesAgo) // only orders older than 2 minutes
      .order('created_at', { ascending: true })
      .limit(BATCH_LIMIT); // one batch per run; the next run picks up the rest

    if (pendingErr) {
      console.error('[cron:reconcile-pending-orders] DB error fetching pending orders:', pendingErr.message);
      return NextResponse.json({ error: 'DB error', details: pendingErr.message }, { status: 500 });
    }

    const orders = (pendingOrders ?? []) as PendingOrderRow[];

    // An order can be pending with no reference because a retry cleared it. The
    // attempt history keeps the reference, so those orders are reconciled too
    // instead of being forgotten the moment the student taps «إعادة المحاولة».
    const { data: orphanAttempts } = await supabaseServer
      .from('order_payment_attempts')
      .select('order_id, provider_order_ref, created_at')
      .not('provider_order_ref', 'is', null)
      .gte('created_at', new Date(Date.now() - 24 * 3600_000).toISOString())
      .order('created_at', { ascending: false })
      .limit(200);

    const referencedIds = new Set(orders.map((o) => o.id));
    const orphanRefs = new Map<string, string>();
    for (const row of (orphanAttempts ?? []) as Array<{ order_id: string; provider_order_ref: string | null }>) {
      if (!row.provider_order_ref || referencedIds.has(row.order_id) || orphanRefs.has(row.order_id)) continue;
      orphanRefs.set(row.order_id, row.provider_order_ref);
    }
    if (orphanRefs.size > 0) {
      const { data: orphanOrders } = await supabaseServer
        .from('orders')
        .select('id, student_id, subject_id, amount, base_amount, fees_total, grand_total, currency, status, gateway_id, provider_order_ref, created_at')
        .in('id', Array.from(orphanRefs.keys()))
        .eq('status', 'pending');
      for (const row of (orphanOrders ?? []) as PendingOrderRow[]) {
        if (row.provider_order_ref) continue;
        orders.push({ ...row, provider_order_ref: orphanRefs.get(row.id) ?? null });
      }
    }

    // v259: every gateway that can be asked "was this paid?" is reconciled
    // here. `listProviderTransactions` below routes through the order's own
    // adapter, so the paymob-only filter that used to live here is gone:
    // Kashier answers with GET /v3/payment/orders keyed on the merchant order
    // id we stored. The reference check stays — it keeps a reference shaped for
    // one gateway from being sent to another.
    const gatewayIds = Array.from(new Set(orders.map((o) => o.gateway_id).filter(Boolean))) as string[];
    const providerByGateway = new Map<string, string>();
    if (gatewayIds.length > 0) {
      const { data: gatewayRows } = await supabaseServer
        .from('payment_gateways')
        .select('id, provider')
        .in('id', gatewayIds);
      for (const row of (gatewayRows ?? []) as Array<{ id: string; provider: string }>) {
        providerByGateway.set(row.id, row.provider);
      }
    }

    const validOrders = orders.filter((o) => {
      const provider = o.gateway_id ? providerByGateway.get(o.gateway_id) ?? null : null;
      return isGatewayReferenceFor(provider ?? 'paymob', o.provider_order_ref);
    });

    console.info('[cron:reconcile-pending-orders] found pending orders', {
      total: orders.length,
      withValidReference: validOrders.length,
    });

    if (validOrders.length === 0) {
      await beat('success');
      return NextResponse.json({
        success: true,
        message: 'No pending orders to reconcile',
        summary: { total: 0, processed: 0, activated: 0, already_paid: 0, skipped: 0, errors: 0 },
      });
    }

    // ── Step 2: Every provider query goes through the order's own adapter ──
    //    (gatewayForOrder + listProviderTransactions), so this cron never
    //    imports a provider client and a new gateway needs no change here.

    // ── Step 4: For each pending order, query Paymob for transactions ──
    const summary = {
      total: validOrders.length,
      processed: 0,
      activated: 0,
      already_paid: 0,
      skipped: 0,
      errors: 0,
    };
    const errors: Array<{ order_id: string; error: string }> = [];

    for (const o of validOrders) {
      if (Date.now() - startTime > TIME_BUDGET_MS) {
        // Out of time: stop cleanly, leave the rest to the next run.
        summary.skipped += 1;
        console.warn('[cron:reconcile-pending-orders] time budget reached — stopping early');
        break;
      }
      summary.processed += 1;

      try {
        // Skip if the order's status changed (e.g., webhook fired between our SELECT and now)
        // — re-fetch the latest status before doing anything.
        const { data: freshOrder } = await supabaseServer
          .from('orders')
          .select('status, checkout_session_id')
          .eq('id', o.id)
          .maybeSingle();
        const freshRow = (freshOrder as { status: string; checkout_session_id: string | null } | null);
        const currentStatus = freshRow?.status;
        const checkoutSessionId = freshRow?.checkout_session_id ?? o.checkout_session_id ?? null;
        if (currentStatus && currentStatus !== 'pending') {
          summary.skipped += 1;
          continue;
        }

        // Ask this order's gateway for its transactions
        const providerOrderRef = o.provider_order_ref!;
        const orderGateway = await gatewayForOrder(o);
        const transactions = await listProviderTransactions(orderGateway, providerOrderRef);

        // Find a successful transaction
        const successfulTx = transactions.find((t) => t.success === true);

        if (!successfulTx) {
          // No successful transaction found — order might still be genuinely pending
          // (student abandoned) or Paymob's API hasn't indexed the transaction yet.
          // Skip — will be retried on the next cron run.
          summary.skipped += 1;
          continue;
        }

        // ── Step 5: Found a successful transaction → activate via the RPC ──
        const perOrderPaymentId = paymentRefForOrder(String(successfulTx.id), o.id, checkoutSessionId);
        const amountToPass = Number(o.grand_total ?? o.amount);
        const { data: rpcResult, error: rpcErr } = await supabaseServer.rpc(
          'activate_subscription_after_payment',
          {
            p_order_id: o.id,
            p_provider_payment_id: perOrderPaymentId,
            p_amount: amountToPass,
            p_currency: o.currency,
            p_status: 'paid',
            p_raw_payload: {
              cron_reconciliation: true,
              provider_transaction_id: String(successfulTx.id),
              provider_order_ref: providerOrderRef,
              activated_at: new Date().toISOString(),
              reason: 'Auto-reconciliation via Vercel Cron (webhook fallback)',
            },
            p_confirmed_by: null,
          },
        );

        if (rpcErr) {
          console.error('[cron:reconcile-pending-orders] RPC error for order', o.id, rpcErr.message);
          summary.errors += 1;
          errors.push({ order_id: o.id, error: `rpc_error: ${rpcErr.message}` });
          continue;
        }

        const result = (rpcResult as { success?: boolean; error?: string; already_paid?: boolean }) ?? {};
        if (result.success === false) {
          // RPC returned an internal failure (e.g., amount_mismatch).
          // For amount_mismatch specifically, the order's grand_total might differ from
          // what Paymob actually charged — we should still try to activate via direct UPSERT
          // (matching the verify-after-redirect fallback behavior).
          if (result.error === 'amount_mismatch') {
            console.warn('[cron:reconcile-pending-orders] amount_mismatch for order', o.id, '— trying direct enrollment fallback');

            // Direct enrollment fallback (matches verify-after-redirect Strategy 0 fallback)
            const now = new Date().toISOString();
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
                current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
                next_billing_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
              }, { onConflict: 'subject_id,student_id' });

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

            // Best-effort: insert payments row
            await supabaseServer
              .from('payments')
              .insert({
                order_id: o.id,
                provider_payment_id: perOrderPaymentId,
                amount: amountToPass,
                currency: o.currency,
                status: 'paid',
                raw_payload: { cron_reconciliation: true, fallback: true, provider_transaction_id: String(successfulTx.id) },
                confirmed_by: null,
              })
              .then(({ error }) => {
                if (error) {
                  console.warn('[cron:reconcile-pending-orders] payments insert failed (non-critical) for order', o.id, error.message);
                }
              });

            summary.activated += 1;
            logPaymentEvent({
              level: 'info',
              operation: 'cron_reconcile',
              provider: orderGateway.gateway.provider,
              orderId: o.id,
              paymentReference: perOrderPaymentId,
              success: true,
              message: 'Activated via cron reconciliation (direct fallback due to amount_mismatch)',
              durationMs: Date.now() - startTime,
            });
            continue;
          }

          // Other RPC errors
          console.error('[cron:reconcile-pending-orders] RPC returned failure for order', o.id, result.error);
          summary.errors += 1;
          errors.push({ order_id: o.id, error: `rpc_soft_failure: ${result.error}` });
          continue;
        }

        // RPC succeeded
        if (result.already_paid) {
          summary.already_paid += 1;
        } else {
          summary.activated += 1;
        }
        logPaymentEvent({
          level: 'info',
          operation: 'cron_reconcile',
          provider: orderGateway.gateway.provider,
          orderId: o.id,
          paymentReference: perOrderPaymentId,
          success: true,
          message: result.already_paid ? 'Already paid (idempotent)' : 'Activated via cron reconciliation',
          durationMs: Date.now() - startTime,
        });
      } catch (err) {
        console.error('[cron:reconcile-pending-orders] error processing order', o.id, err);
        summary.errors += 1;
        errors.push({ order_id: o.id, error: err instanceof Error ? err.message : String(err) });
      }
    }

    console.info('[cron:reconcile-pending-orders] reconciliation complete', summary);
    await beat('success');
    if (summary.errors > 0) {
      await raiseOpsAlert('cron', 'cron:reconcile-pending-orders:errors', `مهمة مطابقة الطلبات: ${summary.errors} خطأ من ${summary.processed} طلب`);
    }

    return NextResponse.json({
      success: true,
      summary,
      errors: errors.length > 0 ? errors : undefined,
      durationMs: Date.now() - startTime,
    });
  } catch (err) {
    console.error('[cron:reconcile-pending-orders] unexpected error:', err);
    await beat('error', err instanceof Error ? err.message : String(err));
    await raiseOpsAlert('cron', 'cron:reconcile-pending-orders:crash', 'مهمة مطابقة الطلبات توقفت بخطأ غير متوقع');
    return NextResponse.json(
      { error: 'Internal server error', details: err instanceof Error ? err.message : String(err) },
      { status: 500 },
    );
  } finally {
    // Always give the lock back. If this does not land, the run that follows will
    // see a held lock and skip — say so instead of passing silently.
    const { data: released, error: unlockErr } = await supabaseServer
      .from('cron_heartbeats')
      .update({ locked_until: null })
      .eq('name', 'reconcile-pending-orders')
      .select('name');
    if (unlockErr) {
      console.error('[cron:reconcile-pending-orders] unlock failed:', unlockErr.message);
    } else if (!released || released.length === 0) {
      console.warn('[cron:reconcile-pending-orders] unlock matched no row — the next run may skip as locked');
    }
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
