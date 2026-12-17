import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

// Import payment core (registers Paymob adapter)
import '@/lib/payment/providers/all';
import { resolveGatewayById } from '@/lib/payment/resolver';
import type { PaymobCredentials, PaymobConfiguration } from '@/lib/payment/providers/paymob/types';
import { API_ERRORS } from '@/lib/api-errors';

interface RouteContext { params: Promise<{ id: string }> }

const INTENTION_URL = 'https://accept.paymob.com/v1/intention/';

/**
 * POST /api/admin/payment-gateways/[id]/probe-intention
 *
 * Sends the SAME request the checkout sends to Paymob's Intention API, then
 * repeats it with the payment method spelled by name, and returns what Paymob
 * answered to each — status, raw body, and the exact `payment_methods` value.
 *
 * Why this exists: the connection test only proves the Secret Key is accepted;
 * it posts an empty body, so it never touches the integration id. When a real
 * checkout fails with 404 "integration", the only way to see the difference is
 * to send the real body. This probe creates unpaid intentions at Paymob (they
 * expire on their own) and writes nothing to our orders, payments or
 * enrollments.
 *
 * SECURITY:
 *   - Admin-only
 *   - Sandbox only
 *   - Never returns credentials (only the Secret Key's first 4 characters)
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  const { id } = await ctx.params;

  let body: Record<string, unknown> = {};
  try { body = await request.json() as Record<string, unknown>; } catch { /* empty body is fine */ }

  const method: 'card' | 'wallet' = body.method === 'wallet' ? 'wallet' : 'card';
  const amountCents = typeof body.amount === 'number' && body.amount > 0 ? Math.round(body.amount) : 100;

  let resolved;
  try {
    resolved = await resolveGatewayById(id);
  } catch (err) {
    return NextResponse.json({
      success: false,
      error: err instanceof Error ? err.message : 'Failed to resolve gateway',
    }, { status: 500 });
  }

  const gateway = resolved.gateway;
  if (gateway.provider !== 'paymob') {
    return NextResponse.json({ success: false, error: 'هذه البوابة ليست Paymob' }, { status: 400 });
  }
  if (gateway.environment !== 'sandbox') {
    return NextResponse.json({ success: false, error: 'الفحص مسموح في بيئة الاختبار فقط' }, { status: 400 });
  }

  const creds = gateway.credentials as unknown as PaymobCredentials;
  const config = gateway.configuration as unknown as PaymobConfiguration;

  const integrationId = method === 'wallet'
    ? creds.walletIntegrationId
    : creds.integrationIds?.[0];

  if (!integrationId) {
    return NextResponse.json({
      success: false,
      error: method === 'wallet'
        ? 'لا يوجد Wallet Integration ID محفوظ'
        : 'لا يوجد Card Integration ID محفوظ',
    }, { status: 400 });
  }

  const baseBody = {
    amount: amountCents,
    currency: 'EGP',
    billing_data: {
      first_name: 'Test',
      last_name: 'Student',
      email: 'test@attendo.local',
      phone_number: '+201000000000',
      building: 'NA',
      floor: 'NA',
      apartment: 'NA',
      city: 'Cairo',
      country: 'EG',
      street: 'NA',
      shipping_method: 'NA',
    },
    extras: { probe: 'intention' },
    special_reference: `probe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    expiration: 3600,
    notification_url: config.notificationUrl,
    redirection_url: config.redirectionUrl,
  };

  // Optional: test one specific integration id (read-only, no writes).
  // Used to check whether another integration the stored key can see belongs
  // to the same account as the stored Secret Key.
  const rawOverride = body.integration_id;
  const overrideId = typeof rawOverride === 'number' && Number.isFinite(rawOverride)
    ? Math.round(rawOverride)
    : typeof rawOverride === 'string' && /^\d+$/.test(rawOverride)
      ? Number(rawOverride)
      : null;

  const variants: Array<{ label: string; payment_methods: unknown }> = overrideId
    ? [{ label: `override_${overrideId}`, payment_methods: [overrideId] }]
    : [
        { label: 'id_number', payment_methods: [integrationId] },
        { label: 'id_string', payment_methods: [String(integrationId)] },
        { label: 'method_name', payment_methods: [method] },
      ];

  const attempts: Array<Record<string, unknown>> = [];

  for (const variant of variants) {
    const payload = { ...baseBody, payment_methods: variant.payment_methods };
    const startedAt = Date.now();
    try {
      const res = await fetch(INTENTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Token ${creds.secretKey}`,
        },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      let parsed: unknown = text;
      try { parsed = JSON.parse(text); } catch { /* keep raw text */ }
      const ok = res.ok;
      const record = parsed as { client_secret?: string; id?: string } | null;
      attempts.push({
        variant: variant.label,
        sent_payment_methods: variant.payment_methods,
        http_status: res.status,
        ok,
        ms: Date.now() - startedAt,
        intention_id: ok ? record?.id ?? null : null,
        client_secret_present: ok ? !!record?.client_secret : false,
        response: ok ? undefined : String(text).slice(0, 600),
      });
    } catch (err) {
      attempts.push({
        variant: variant.label,
        sent_payment_methods: variant.payment_methods,
        http_status: null,
        ok: false,
        error: err instanceof Error ? err.message : 'request failed',
      });
    }
  }

  // ── Read-only: which integrations can this account actually see? ──
  // The Intention API says the id "does not exist in our system", so the
  // useful next fact is the list Paymob returns for the same key.
  let integrations: Record<string, unknown> | null = null;
  try {
    const tokenRes = await fetch('https://accept.paymob.com/api/auth/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: creds.apiKey ?? creds.secretKey }),
    });
    const tokenJson = await tokenRes.json().catch(() => ({})) as { token?: string };
    if (tokenJson?.token) {
      const listRes = await fetch(
        'https://accept.paymob.com/api/ecommerce/integrations?is_plugin=true&is_next=yes&page_size=100',
        { headers: { Authorization: `Bearer ${tokenJson.token}` } },
      );
      const listText = await listRes.text();
      integrations = { status: listRes.status, body: listText.slice(0, 1500) };
    } else {
      integrations = {
        status: tokenRes.status,
        error: API_ERRORS.TOKEN_MISSING, code: 'TOKEN_MISSING',
        body: JSON.stringify(tokenJson).slice(0, 300),
      };
    }
  } catch (err) {
    integrations = { error: err instanceof Error ? err.message : 'integration list failed' };
  }

  return NextResponse.json({
    success: true,
    probe: {
      method,
      integration_id_used: overrideId ?? integrationId,
      integration_id_override: overrideId,
      integration_ids_stored: creds.integrationIds ?? [],
      wallet_integration_id: creds.walletIntegrationId ?? null,
      legacy_api_key_present: !!creds.apiKey,
      secret_key_prefix: creds.secretKey ? `${creds.secretKey.slice(0, 4)}...` : null,
      secret_key_length: creds.secretKey?.length ?? 0,
      public_key_prefix: creds.publicKey ? `${creds.publicKey.slice(0, 4)}...` : null,
      notification_url: config.notificationUrl ?? null,
      redirection_url: config.redirectionUrl ?? null,
      request_body_sent: { ...baseBody, payment_methods: variants[0].payment_methods },
    },
    attempts,
    integrations,
  });
}
