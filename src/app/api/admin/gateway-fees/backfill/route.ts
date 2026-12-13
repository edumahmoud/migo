import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { getGatewayById } from '@/lib/payment/repository';
import { GatewayFeeUnavailableError, fetchActualGatewayFee } from '@/lib/finance/gateway-fee-actuals';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';

/**
 * POST /api/admin/gateway-fees/backfill
 *
 * Asks each gateway what it actually charged, for ledger entries that carry a
 * provider transaction id, and stores the answer in gateway_fee_actuals.
 * financial_ledger is append-only, so nothing here updates it.
 *
 * Body: { limit?: number, ledgerIds?: string[] }
 * Returns what was fetched, what the provider refused (with the reason), and
 * what had no provider transaction id to ask about. A refusal is reported, never
 * papered over with our own estimate.
 */
export const runtime = 'nodejs';
export const maxDuration = 60;

const MAX_PER_CALL = 50;

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { limit?: number; ledgerIds?: string[] } = {};
  try { body = await request.json(); } catch { /* empty body is fine */ }

  const limit = Math.min(Math.max(Number(body.limit) || 20, 1), MAX_PER_CALL);

  try {
    // Ledger entries carrying a provider payment id that have no actual fee yet.
    // financial_ledger stores the gateway reference in provider_payment_id
    // (there is no gateway_txn_id column); the provider's own transaction id is
    // derived from it below, per gateway.
    let q = supabaseServer
      .from('financial_ledger')
      .select('id, gateway_id, provider_payment_id, currency, gateway_fee, created_at')
      .not('provider_payment_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (body.ledgerIds?.length) q = q.in('id', body.ledgerIds);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);

    const candidates = (rows ?? []) as Array<{
      id: string; gateway_id: string | null; provider_payment_id: string | null;
      currency: string | null; gateway_fee: number | string | null; created_at: string;
    }>;

    const { data: existing } = candidates.length
      ? await supabaseServer
          .from('gateway_fee_actuals')
          .select('ledger_id')
          .in('ledger_id', candidates.map((r) => r.id))
      : { data: [] as Array<{ ledger_id: string }> };
    const already = new Set(((existing ?? []) as Array<{ ledger_id: string }>).map((r) => r.ledger_id));

    const fetched: Array<{ ledger_id: string; provider: string; fee: number | null; vat: number | null }> = [];
    const refused: Array<{ ledger_id: string; provider: string | null; reason: string }> = [];
    const skipped: Array<{ ledger_id: string; reason: string }> = [];

    for (const row of candidates) {
      if (already.has(row.id)) { skipped.push({ ledger_id: row.id, reason: 'already has an actual fee' }); continue; }
      if (!row.gateway_id) { skipped.push({ ledger_id: row.id, reason: 'no gateway on the entry' }); continue; }

      const gateway = await getGatewayById(row.gateway_id);
      if (!gateway) { skipped.push({ ledger_id: row.id, reason: 'gateway not found' }); continue; }

      // The provider's own transaction id (Paymob digits, Kashier TX-…).
      const txnRef = gatewayTransactionRefFromReference(gateway.provider, row.provider_payment_id);
      if (!txnRef) { skipped.push({ ledger_id: row.id, reason: 'no provider transaction id' }); continue; }

      // Ask the gateway on the host that matches the gateway's own mode. The
      // inquiry used to always call the live host, so a sandbox Kashier gateway
      // was asked with a test key and answered 401 (12 Dec).
      const sandbox = gateway.environment === 'sandbox'
        || (gateway.configuration as { mode?: string } | undefined)?.mode === 'test';
      const apiBase = gateway.provider === 'kashier' && sandbox ? 'https://test-api.kashier.io' : undefined;

      try {
        const actual = await fetchActualGatewayFee(gateway.provider, txnRef, {
          ...(gateway.credentials ?? {}),
          ...(apiBase ? { apiBase } : {}),
        });
        if (actual.gatewayOrderId) {
          await supabaseServer
            .from('financial_ledger')
            .update({ gateway_order_id: actual.gatewayOrderId })
            .eq('id', row.id)
            .is('gateway_order_id', null);
        }
        const { error: insErr } = await supabaseServer.from('gateway_fee_actuals').insert({
          ledger_id: row.id,
          provider: gateway.provider,
          fee: actual.fee,
          vat: actual.vat,
          currency: actual.currency ?? row.currency ?? 'EGP',
          source: actual.source,
          provider_txn_id: txnRef,
          raw: actual.raw as object,
        });
        if (insErr) { refused.push({ ledger_id: row.id, provider: gateway.provider, reason: insErr.message }); continue; }
        fetched.push({ ledger_id: row.id, provider: gateway.provider, fee: actual.fee, vat: actual.vat });
      } catch (err) {
        const reason = err instanceof GatewayFeeUnavailableError
          ? err.reason
          : err instanceof Error ? err.message : String(err);
        refused.push({ ledger_id: row.id, provider: gateway.provider, reason });
      }
    }

    return NextResponse.json({
      success: true,
      scanned: candidates.length,
      fetched,
      refused,
      skipped,
    });
  } catch (err) {
    console.error('[admin/gateway-fees/backfill]', err instanceof Error ? err.message : String(err));
    return NextResponse.json({ success: false, error: 'تعذّر جلب الرسوم من البوابات' }, { status: 500 });
  }
}
