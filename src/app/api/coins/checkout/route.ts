import { NextRequest, NextResponse } from 'next/server';
import { randomUUID, createHmac } from 'crypto';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { createCoinCheckout } from '@/lib/coins/provider';
import { resolveCoinGateway, COIN_GATEWAY_MESSAGES } from '@/lib/coins/gateway';
import { getUserRole } from '@/lib/auth-helpers';

/** Roles that administer the platform; they never buy coins. */
const ADMIN_ROLES = ['admin', 'superadmin', 'registration_agent'];

/**
 * POST /api/coins/checkout — start a Coins top-up.
 *
 * The gateway is whatever the platform has enabled: the sandbox gateways are read from
 * `payment_gateways`, the default one is used when several are enabled, and the provider is pinned
 * on the coin order before the payment is created. Nothing here reads or writes a gateway setting,
 * and no course order or subscription row is touched.
 *
 * Fail-closed: with no usable gateway the request is refused. The local mock checkout page is only
 * returned when COINS_MOCK_CHECKOUT=true (local fixtures and tests), so a real deployment can never
 * hand out a "paid" page without a provider behind it.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { packageId?: string } = {};
  try { body = (await request.json()) as { packageId?: string }; } catch { /* empty body is fine */ }
  if (!body.packageId) return NextResponse.json({ success: false, error: 'الباقة مطلوبة' }, { status: 400 });

  const { data: pkg } = await supabaseServer
    .from('coin_packages')
    .select('id, name, coins, price_egp, currency, is_active, audience')
    .eq('id', body.packageId)
    .maybeSingle();

  const row = pkg as { id: string; name: string; coins: number; price_egp: number; currency: string; is_active: boolean; audience: string } | null;
  if (!row || !row.is_active) return NextResponse.json({ success: false, error: 'الباقة غير متاحة' }, { status: 404 });

  // A non-positive price must never reach a gateway: it would create a zero-amount session that
  // Kashier accepts and that can never credit meaningfully.
  if (!Number.isFinite(Number(row.price_egp)) || Number(row.price_egp) <= 0) {
    return NextResponse.json(
      { success: false, error: 'سعر الباقة غير صالح، تواصل مع الدعم', code: 'PACKAGE_PRICE_INVALID' },
      { status: 400 },
    );
  }

  const role = (await getUserRole(auth.user.id)) ?? 'student';

  // Coins are bought by students (and teachers, who have their own packages). An
  // administrative account does not spend: it reads the balance and stops here. The
  // refusal comes before any order row, so nothing half-started is left behind.
  if (ADMIN_ROLES.includes(role)) {
    return NextResponse.json(
      { success: false, code: 'COINS_STUDENT_ONLY', error: 'شراء الكوينز متاح لحسابات الطلاب والمعلمين فقط.' },
      { status: 403 },
    );
  }

  const providerOrderRef = `coin_${randomUUID()}`;

  // The mock page exists for local fixtures only; it is never the answer to a real deployment.
  const mockAllowed = process.env.COINS_MOCK_CHECKOUT === 'true';

  const resolution = await resolveCoinGateway();
  if (!resolution.ok && !mockAllowed) {
    return NextResponse.json(
      {
        success: false,
        code: 'COINS_GATEWAY_UNAVAILABLE',
        reason: resolution.reason,
        error: COIN_GATEWAY_MESSAGES[resolution.reason],
      },
      { status: 503 },
    );
  }

  // Pin the provider on the order at creation: a later default-gateway switch must not move a
  // pending top-up to a different gateway on retry.
  const pinned = resolution.ok
    ? { provider: resolution.gateway.provider, gateway_id: resolution.gateway.id }
    : { provider: 'sandbox', gateway_id: null as string | null };

  const { data: inserted, error } = await supabaseServer
    .from('coin_orders')
    .insert({
      user_id: auth.user.id,
      package_id: row.id,
      coins: row.coins,
      price_egp: row.price_egp,
      currency: row.currency,
      provider: pinned.provider,
      gateway_id: pinned.gateway_id,
      provider_order_ref: providerOrderRef,
      status: 'pending',
      checkout_url: null,
    })
    .select('id, price_egp, currency, coins')
    .single();

  if (error || !inserted) {
    return NextResponse.json({ success: false, error: 'تعذّر إنشاء طلب الشحن' }, { status: 500 });
  }

  const order = inserted as { id: string; price_egp: number; currency: string; coins: number };
  // The provider gets an absolute URL — Kashier rejects a relative one with 400
  // "merchantRedirect" must be a valid URL before a session exists — and it points back into the
  // app, never at the mock page: a buyer returning from the gateway must land on our own screen,
  // where the checkout sheet is waiting, not on a test page that cannot confirm anything.
  const redirectUrl = `${request.nextUrl.origin}/?coins_topup=${encodeURIComponent(providerOrderRef)}`;

  // The hosted checkout needs a customer: Kashier answers 400 "customer" is required without one,
  // so the buyer's email and name travel with the session exactly as they do on the course checkout.
  const { data: buyerRow } = await supabaseServer
    .from('users')
    .select('email, name')
    .eq('id', auth.user.id)
    .maybeSingle();
  const buyer = buyerRow as { email: string | null; name: string | null } | null;

  if (resolution.ok) {
    let session: Awaited<ReturnType<typeof createCoinCheckout>> = null;
    try {
      session = await createCoinCheckout(
        {
          coinOrderId: order.id,
          amount: Number(order.price_egp),
          currency: order.currency,
          customerEmail: buyer?.email ?? auth.user.email ?? undefined,
          customerName: buyer?.name ?? undefined,
          redirectUrl,
        },
        resolution.gateway,
      );
    } catch {
      session = null;
    }

    if (!session) {
      // The gateway refused or errored: close the order instead of showing a checkout that pays nothing.
      await supabaseServer
        .from('coin_orders')
        .update({ status: 'failed', updated_at: new Date().toISOString() })
        .eq('id', order.id);
      return NextResponse.json(
        {
          success: false,
          code: 'COINS_GATEWAY_FAILED',
          reason: 'provider_create_failed',
          provider: resolution.gateway.provider,
          error: 'تعذّر بدء الدفع على البوابة المفعّلة. لم يُخصم أي مبلغ، جرّب بعد قليل.',
        },
        { status: 502 },
      );
    }

    await supabaseServer
      .from('coin_orders')
      .update({
        provider_order_ref: session.providerOrderReference ?? providerOrderRef,
        provider_payment_ref: session.paymentReference ?? null,
        checkout_url: session.checkoutUrl,
        updated_at: new Date().toISOString(),
      })
      .eq('id', order.id);

    return NextResponse.json({
      success: true,
      mode: 'provider',
      provider: session.provider,
      gateway_id: session.gatewayId,
      role,
      order: {
        id: order.id,
        coins: Number(order.coins),
        amount: Number(order.price_egp),
        currency: order.currency,
        status: 'pending',
        checkout_url: session.checkoutUrl,
      },
    });
  }

  // Mock path (COINS_MOCK_CHECKOUT=true only): a local fixture page, labelled as such.
  const mockUrl = `/coins/sandbox-pay?ref=${providerOrderRef}&sig=${signSandbox(providerOrderRef)}`;
  await supabaseServer
    .from('coin_orders')
    .update({ checkout_url: mockUrl, updated_at: new Date().toISOString() })
    .eq('id', order.id);

  return NextResponse.json({
    success: true,
    mode: 'mock',
    provider: 'sandbox',
    mock_reason: resolution.ok ? 'mock_forced' : resolution.reason,
    role,
    order: {
      id: order.id,
      coins: Number(order.coins),
      amount: Number(order.price_egp),
      currency: order.currency,
      status: 'pending',
      checkout_url: mockUrl,
    },
  });
}

export function signSandbox(providerOrderRef: string): string {
  const secret = process.env.COINS_SANDBOX_WEBHOOK_SECRET || '';
  return createHmac('sha256', secret).update(providerOrderRef).digest('hex');
}
