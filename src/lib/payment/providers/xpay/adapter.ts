/**
 * XPay Adapter — implements PaymentGateway
 *
 * Flow (hosted checkout):
 *   1. We create a checkout session at POST https://api.xpay.app/checkout/sessions
 *      with our order id in metadata and a redirect URL back to us.
 *   2. XPay returns { id: 'cs_…', url } — we send the student to `url`.
 *   3. XPay delivers signed events (XPay-Signature) to our webhook:
 *      checkout.session.completed / .async_payment_succeeded / .expired.
 *   4. The webhook's paymentIntentId (pi_…) is the reference a refund needs.
 *
 * Written from XPay's public API reference. NOT yet exercised against a live
 * XPay account: the request/response shapes below follow the documented
 * fields, but every call still has to be verified with real test keys.
 */

import type {
  PaymentGateway,
  PaymentMethodId,
  StoredPaymentMethod,
  GatewayCapabilities,
  CreatePaymentInput,
  CreatePaymentResult,
  VerifyPaymentInput,
  VerifyPaymentResult,
  WebhookInput,
  WebhookResult,
  GatewayConnectionTestResult,
  GatewayCredentials,
  GatewayConfiguration,
} from '../../types';
import type { XPayCredentials, XPayConfiguration, XPayCheckoutSession } from './types';
import { verifyXPaySignature } from './hmac';
import { createCheckoutSession, getCheckoutSession, XPayApiError } from './client';
import { logPaymentEvent } from '../../logger';

const CAPABILITIES: GatewayCapabilities = {
  // Refunds are documented (POST /refunds) but stay switched off until they are
  // verified against a live account — no untested money movement.
  supportsRefund: false,
  supportsVerify: true,
  supportsWebhook: true,
  supportsTestConnection: true,
  supportsRedirectCheckout: true,
  supportsEmbeddedCheckout: false,
};

/** EGP (and the other supported currencies) are charged in the smallest unit. */
function toMinorUnits(amount: number): number {
  return Math.round(amount * 100);
}

function fromMinorUnits(amount: number | null | undefined): number {
  return typeof amount === 'number' ? amount / 100 : 0;
}

function asConfig(configuration?: GatewayConfiguration): XPayConfiguration {
  return (configuration ?? {}) as unknown as XPayConfiguration;
}

interface XPayEventEnvelope {
  object?: string;
  type?: string;
  data?: { object?: XPayCheckoutSession & { id?: string; object?: string } } | XPayCheckoutSession;
}

export class XPayAdapter implements PaymentGateway {
  readonly provider = 'xpay';
  readonly capabilities = CAPABILITIES;

  listMethods(_credentials: GatewayCredentials, configuration?: GatewayConfiguration): PaymentMethodId[] {
    const methods = asConfig(configuration).paymentMethodTypes;
    if (Array.isArray(methods) && methods.length > 0) return methods as PaymentMethodId[];
    return ['card', 'wallet', 'fawry'];
  }

  parsePaymentReference(reference: string): string | null {
    const [head] = reference.split(':');
    return head || null;
  }

  paymentMethodFromData(data: unknown): StoredPaymentMethod | undefined {
    const payload = data as { paymentMethod?: { type?: string; card?: { brand?: string; last4?: string } } } | undefined;
    const method = payload?.paymentMethod;
    if (!method?.type) return undefined;
    const kind: StoredPaymentMethod['kind'] = method.type === 'card' ? 'card' : 'wallet';
    const masked = method.card?.last4 ? `•••• ${method.card.last4}` : undefined;
    return masked ? { kind, masked } : { kind };
  }

  async createPayment(
    input: CreatePaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<CreatePaymentResult> {
    const creds = credentials as unknown as XPayCredentials;
    const config = asConfig(configuration);

    if (!creds?.secretKey) {
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'xpay',
        orderId: input.orderId,
        success: false,
        errorCode: 'MISSING_CREDENTIALS',
        message: 'XPay adapter called without a secretKey',
      });
      return {
        success: false,
        provider: 'xpay',
        metadata: { errorCode: 'MISSING_CREDENTIALS', message: 'مفتاح XPay السري غير محفوظ — راجع إعدادات البوابة' },
      };
    }

    const redirectUrl = input.redirectUrl || config.redirectUrl;
    if (!redirectUrl) {
      return {
        success: false,
        provider: 'xpay',
        metadata: { errorCode: 'MISSING_REDIRECT_URL', message: 'رابط الرجوع بعد الدفع غير مضبوط في إعدادات بوابة XPay' },
      };
    }

    const body: Record<string, unknown> = {
      mode: 'payment',
      uiMode: 'hosted',
      currency: input.currency || 'EGP',
      // Inline price: one unit of the whole order amount.
      priceData: {
        currency: input.currency || 'EGP',
        unitAmount: toMinorUnits(input.amount),
        type: 'ONE_TIME',
      },
      quantity: 1,
      afterCompletion: { type: 'redirect', redirect: { url: redirectUrl } },
      cancelUrl: redirectUrl,
      metadata: { order_id: input.orderId },
      externalCustomerId: input.orderId,
      locale: config.locale && config.locale !== 'auto' ? config.locale : 'ar',
    };

    if (input.customerEmail || input.customerName || input.customerPhone) {
      body.customerDetails = {
        email: input.customerEmail,
        name: input.customerName,
        phone: input.customerPhone,
      };
    }
    const methods = config.paymentMethodTypes;
    if (Array.isArray(methods) && methods.length > 0) body.paymentMethodTypes = methods;

    const startedAt = Date.now();
    try {
      const session = await createCheckoutSession(body, creds.secretKey);
      logPaymentEvent({
        level: 'info',
        operation: 'createPayment',
        provider: 'xpay',
        orderId: input.orderId,
        success: true,
        paymentReference: session.id,
        message: `XPay checkout session created: ${session.id}`,
        durationMs: Date.now() - startedAt,
      });
      return {
        success: true,
        provider: 'xpay',
        paymentReference: session.id,
        providerOrderReference: session.id,
        checkoutUrl: session.url ?? undefined,
        metadata: {
          sessionId: session.id,
          paymentIntentId: session.paymentIntentId ?? null,
          paymentStatus: session.paymentStatus ?? 'unpaid',
        },
      };
    } catch (error) {
      const apiError = error instanceof XPayApiError ? error : null;
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'xpay',
        orderId: input.orderId,
        success: false,
        errorCode: apiError ? `XPAY_${apiError.status}` : 'XPAY_NETWORK',
        message: `XPay session failed: ${error instanceof Error ? error.message : 'unknown'}`,
        durationMs: Date.now() - startedAt,
      });
      return {
        success: false,
        provider: 'xpay',
        metadata: {
          errorCode: apiError ? `XPAY_${apiError.status}` : 'XPAY_NETWORK',
          message: `فشل إنشاء جلسة دفع XPay: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`,
        },
      };
    }
  }

  async verifyPayment(
    input: VerifyPaymentInput,
    credentials: GatewayCredentials,
  ): Promise<VerifyPaymentResult> {
    const creds = credentials as unknown as XPayCredentials;
    const sessionId = input.providerOrderReference || input.paymentReference;
    if (!creds?.secretKey || !sessionId) {
      return { success: false, status: 'pending', amount: 0, currency: 'EGP' };
    }

    try {
      const session = await getCheckoutSession(sessionId, creds.secretKey);
      const status = session.paymentStatus === 'paid'
        ? 'paid'
        : session.status === 'expired'
          ? 'cancelled'
          : 'pending';
      return {
        success: session.paymentStatus === 'paid',
        status,
        amount: fromMinorUnits(session.amount),
        currency: session.currency || 'EGP',
        providerTransactionId: session.paymentIntentId ?? session.id,
        metadata: { sessionId: session.id, paymentStatus: session.paymentStatus, sessionStatus: session.status },
      };
    } catch (error) {
      return {
        success: false,
        status: 'pending',
        amount: 0,
        currency: 'EGP',
        metadata: { message: error instanceof Error ? error.message : 'XPay inquiry failed' },
      };
    }
  }

  async handleWebhook(
    input: WebhookInput,
    credentials: GatewayCredentials,
  ): Promise<WebhookResult> {
    const creds = credentials as unknown as XPayCredentials;
    if (!creds?.webhookSecret) {
      logPaymentEvent({
        level: 'error',
        operation: 'handleWebhook',
        provider: 'xpay',
        success: false,
        errorCode: 'MISSING_CREDENTIALS',
        message: 'XPay webhook received but webhookSecret is missing',
      });
      return { success: false, provider: 'xpay', status: 'pending', metadata: { message: 'سر الـ webhook غير محفوظ' } };
    }

    const signatureHeader =
      input.headers['xpay-signature'] ?? input.headers['XPay-Signature'] ?? input.headers['X-Pay-Signature'];
    const check = verifyXPaySignature(input.rawBody, signatureHeader, creds.webhookSecret);
    if (!check.valid) {
      logPaymentEvent({
        level: 'error',
        operation: 'handleWebhook',
        provider: 'xpay',
        success: false,
        errorCode: 'WEBHOOK_VERIFICATION_FAILED',
        message: `XPay signature rejected (${check.reason ?? 'invalid'})`,
      });
      return { success: false, provider: 'xpay', status: 'pending', metadata: { message: 'signature mismatch', reason: check.reason } };
    }

    let envelope: XPayEventEnvelope;
    try {
      envelope = JSON.parse(input.rawBody) as XPayEventEnvelope;
    } catch {
      return { success: false, provider: 'xpay', status: 'pending', metadata: { message: 'Invalid JSON body' } };
    }

    const session = (envelope.data && 'object' in envelope.data && envelope.data.object
      ? envelope.data.object
      : envelope.data) as XPayCheckoutSession | undefined;
    if (!session?.id) {
      return { success: false, provider: 'xpay', status: 'pending', metadata: { message: 'No session in event' } };
    }

    const eventType = envelope.type ?? '';
    const orderId = typeof session.metadata?.order_id === 'string' ? session.metadata.order_id : undefined;
    const paid = session.paymentStatus === 'paid';
    const expired = eventType === 'checkout.session.expired' || session.status === 'expired';

    const status = paid ? 'paid' : expired ? 'cancelled' : 'pending';

    logPaymentEvent({
      level: 'info',
      operation: 'handleWebhook',
      provider: 'xpay',
      orderId,
      success: true,
      paymentReference: session.id,
      message: `XPay webhook ${eventType || '(no type)'} → ${status}`,
    });

    return {
      success: true,
      provider: 'xpay',
      orderId,
      status,
      amount: fromMinorUnits(session.amount),
      currency: session.currency || 'EGP',
      paymentReference: session.paymentIntentId ?? session.id,
      providerTransactionId: session.paymentIntentId ?? session.id,
      paidAt: paid ? new Date().toISOString() : undefined,
      metadata: {
        eventType,
        sessionId: session.id,
        paymentStatus: session.paymentStatus,
        // Fawry-style offline methods complete with paymentStatus 'unpaid' and a
        // reference the student pays with; the paid event follows later.
        asyncPayment: session.paymentStatus === 'unpaid',
      },
    };
  }

  async testConnection(credentials: GatewayCredentials): Promise<GatewayConnectionTestResult> {
    const creds = credentials as unknown as XPayCredentials;
    const testedAt = new Date().toISOString();
    if (!creds?.secretKey) {
      return { success: false, provider: 'xpay', message: 'مفتاح XPay السري غير محفوظ', testedAt };
    }
    try {
      // A key that is accepted answers 404 for an unknown session; 401/403 means
      // the key itself is wrong.
      await getCheckoutSession('cs_connection_probe', creds.secretKey);
      return { success: true, provider: 'xpay', message: 'المفتاح مقبول لدى XPay', testedAt };
    } catch (error) {
      if (error instanceof XPayApiError && error.status === 404) {
        return { success: true, provider: 'xpay', message: 'المفتاح مقبول لدى XPay', testedAt };
      }
      if (error instanceof XPayApiError && (error.status === 401 || error.status === 403)) {
        return { success: false, provider: 'xpay', message: 'XPay رفض المفتاح (401/403) — تأكد أنه مفتاح سري صحيح', testedAt };
      }
      return {
        success: false,
        provider: 'xpay',
        message: `تعذّر الوصول إلى XPay: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`,
        testedAt,
      };
    }
  }
}

export const xpayAdapter = new XPayAdapter();
