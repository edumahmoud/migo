import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import '@/lib/payment/providers/paymob';
import { resolveGatewayById } from '@/lib/payment/resolver';
import { getAuthToken, inspectTransaction } from '@/lib/payment/providers/paymob/client';
import type { PaymobCredentials } from '@/lib/payment/providers/paymob/types';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/refunds/[id]/verify
 *
 * Read-only check against Paymob (Transaction Inquiry): does Paymob's own record
 * of the ORIGINAL transaction show the same refunded total as our refunds ledger?
 * Never changes money. Stores the check time and Paymob's refunded total on the
 * refund row. Returns Paymob's fee fields as reported (no credentials).
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);
  const { id } = await ctx.params;

  const { data: ref } = await supabaseServer
    .from('refunds').select('id, ledger_id, gateway_id, provider_transaction_id, mode').eq('id', id).maybeSingle();
  const r = ref as { id: string; ledger_id: string; gateway_id: string | null; provider_transaction_id: string | null; mode: string } | null;
  if (!r) return NextResponse.json({ success: false, error: 'الاسترداد غير موجود' }, { status: 404 });
  if (r.mode !== 'gateway' || !r.gateway_id || !r.provider_transaction_id) {
    return NextResponse.json({ success: false, error: 'هذا استرداد يدوي ولا توجد معاملة لدى Paymob للتحقق منها' }, { status: 400 });
  }

  let facts;
  try {
    const { gateway } = await resolveGatewayById(r.gateway_id);
    const creds = gateway.credentials as unknown as PaymobCredentials;
    if (!creds.apiKey) throw new Error('no legacy api key');
    const token = await getAuthToken(creds.apiKey);
    facts = await inspectTransaction(token, r.provider_transaction_id);
  } catch {
    return NextResponse.json({ success: false, error: 'تعذّر الاستعلام من Paymob' }, { status: 502 });
  }

  const { data: rows } = await supabaseServer
    .from('refunds').select('amount').eq('ledger_id', r.ledger_id).eq('status', 'completed');
  const dbCents = Math.round(((rows ?? []) as { amount: number }[]).reduce((a, x) => a + Number(x.amount), 0) * 100);
  const paymobCents = facts.refundedAmountCents ?? 0;
  const match = dbCents === paymobCents;

  await supabaseServer.from('refunds').update({
    verified_at: new Date().toISOString(),
    verified_paymob_refunded_cents: paymobCents,
    updated_at: new Date().toISOString(),
  }).eq('id', r.id);

  return NextResponse.json({
    success: true,
    match,
    paymob: {
      success: facts.success, is_refunded: facts.isRefunded, amount_cents: facts.amountCents ?? null,
      refunded_amount_cents: facts.refundedAmountCents ?? null, accept_fees_cents: facts.acceptFeesCents ?? null,
    },
    ledger: { refunded_cents: dbCents },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
