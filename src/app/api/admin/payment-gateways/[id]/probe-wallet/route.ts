import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

// Import payment core (registers the Paymob adapter)
import '@/lib/payment/providers/all';
import { PaymentService, isPaymentError, getGatewayById } from '@/lib/payment';
import { logPaymentEvent } from '@/lib/payment/logger';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/payment-gateways/[id]/probe-wallet
 *
 * One test-mode wallet request, so an admin can find out whether the wallet
 * integration actually accepts a wallet payment — without touching a real
 * student order.
 *
 * Why this exists: the student wallet path is bound to a real order, and a
 * successful test payment fires a webhook our own handler cannot tell apart
 * from a live one. Running that on a real order would mark it paid. This probe
 * only talks to the gateway: it creates the gateway's order, asks for the
 * wallet payment, and returns whatever the gateway answered. It never writes to
 * our orders, payments or enrollments.
 *
 * Defaults to Paymob's own sandbox wallet number and 1 EGP.
 *
 * SECURITY:
 *   - Admin-only
 *   - Never returns credentials
 *   - Refuses to run when the gateway is not in a sandbox environment
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  const { id } = await ctx.params;

  let body: Record<string, unknown> = {};
  try { body = await request.json() as Record<string, unknown>; } catch { /* empty body is fine */ }

  // Paymob's documented sandbox wallet number.
  const msisdn = typeof body.msisdn === 'string' && body.msisdn.trim()
    ? body.msisdn.trim()
    : '01010101010';
  const amount = typeof body.amount === 'number' && body.amount > 0 ? body.amount : 1;

  const stages: Array<{ stage: string; success: boolean; message: string; data?: Record<string, unknown> }> = [];

  try {
    const gateway = await getGatewayById(id);
    if (!gateway) {
      return NextResponse.json({ success: false, error: 'البوابة غير موجودة' }, { status: 404 });
    }
    if (gateway.environment !== 'sandbox') {
      return NextResponse.json(
        { success: false, error: 'المحاولة دي مسموحة على بيئة sandbox بس' },
        { status: 400 },
      );
    }

    const walletIntegrationId = (gateway.credentials as { walletIntegrationId?: unknown }).walletIntegrationId;
    stages.push({
      stage: 'wallet_integration',
      success: Number(walletIntegrationId) > 0,
      message: `walletIntegrationId=${String(walletIntegrationId ?? 'not set')}`,
    });
    if (!(Number(walletIntegrationId) > 0)) {
      return NextResponse.json({
        success: false,
        error: 'مفيش Wallet Integration ID محفوظ في إعدادات البوابة',
        stages,
      }, { status: 400 });
    }

    const result = await PaymentService.createWalletPayment(
      {
        orderId: `wallet-probe-${Date.now()}`,
        amount,
        currency: 'EGP',
        msisdn,
        customerEmail: 'probe@attenddo.local',
        customerName: 'Wallet Probe',
        description: 'Wallet probe',
      },
      id,
    );

    stages.push({
      stage: 'wallet_request',
      success: result.success,
      message: result.success
        ? `Gateway accepted the wallet request (reference ${result.paymentReference ?? 'n/a'})`
        : 'Gateway rejected the wallet request',
      data: { providerOrderReference: result.providerOrderReference ?? null },
    });

    logPaymentEvent({
      level: result.success ? 'info' : 'warn',
      operation: 'gatewayManagement',
      provider: gateway.provider,
      success: result.success,
      message: `Wallet probe: ${result.success ? 'accepted' : 'rejected'}`,
    });

    return NextResponse.json({
      success: result.success,
      approvalUrl: result.approvalUrl ?? null,
      paymentReference: result.paymentReference ?? null,
      amount,
      stages,
    });
  } catch (err) {
    const message = isPaymentError(err)
      ? err.message
      : (err instanceof Error ? err.message : 'فشل طلب المحفظة');
    stages.push({ stage: 'wallet_request', success: false, message });
    logPaymentEvent({
      level: 'error',
      operation: 'gatewayManagement',
      success: false,
      message: `Wallet probe failed: ${message}`,
    });
    return NextResponse.json({ success: false, error: message, stages }, { status: 502 });
  }
}
