/**
 * Kashier Adapter — implements PaymentGateway
 *
 * Flow (hosted checkout):
 *   1. POST /v3/payment/sessions with the amount as "100.00", our order id in
 *      `order`, and merchantRedirect back to us. Kashier answers with
 *      sessionUrl — we send the student there.
 *   2. Kashier posts events to serverWebhook (or a configured webhook) signed
 *      with x-kashier-signature. `event` alone is not success: data.status
 *      (SUCCESS / FAILURE / PENDING) is what decides.
 *   3. data.merchantOrderId is our order id; data.transactionId is the
 *      reference we keep.
 *
 * Written from Kashier's public API reference. NOT yet exercised against a
 * live Kashier account.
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
  ProviderTransaction,
  WebhookInput,
  WebhookResult,
  GatewayConnectionTestResult,
  GatewayCredentials,
  GatewayConfiguration,
  RedirectVerificationResult,
  RefundInput,
  RefundResult,
} from '../../types';
import { PaymentVerificationFailedError } from '../../errors';
import type { KashierCredentials, KashierConfiguration, KashierWebhookPayload } from './types';
import { matchesKashierSignature, verifyKashierSignature } from './hmac';
import { createPaymentSession, getPaymentSessionPayment, searchOrdersByMerchantOrder, refundOrder, KashierApiError } from './client';
import { appendGatewayIdToUrl } from '../../utils';
import { logPaymentEvent } from '../../logger';

/** AttenDo teal — the accent the hosted checkout uses when the gateway config sets none. */
const DEFAULT_BRAND_COLOR = '#0d9488';
const DEFAULT_CHECKOUT_BACKGROUND = '#ffffff';
/** Shown on the hosted page under the amount when the caller passes no description. */
const DEFAULT_DESCRIPTION = 'اشتراك مقرر على منصة AttenDo';
const CAPABILITIES: GatewayCapabilities = {
  // PUT /v3/payment/refund/{orderId} with apiOperation=REFUND repays the student
  // in part or in full from the merchant balance; the answer is SUCCESS, PENDING
  // or FAILURE.
  supportsRefund: true,
  supportsVerify: true,
  supportsWebhook: true,
  supportsTestConnection: true,
  supportsRedirectCheckout: true,
  supportsEmbeddedCheckout: true,
};

function asConfig(configuration?: GatewayConfiguration): KashierConfiguration {
  return (configuration ?? {}) as unknown as KashierConfiguration;
}

/**
 * Kashier's `amount` is the currency's MAJOR unit, as a string with decimals —
 * its own reference request sends "100.00" for 100 EGP, and its webhook reports
 * the same major-unit value. There is no minor-unit conversion on either side:
 * a 350.00 EGP order is "350.00" out and 350 back.
 */
function toMajorUnitString(amount: number): string {
  return Number(amount).toFixed(2);
}

/**
 * The URL Kashier posts its signed events to.
 *
 * Kashier has no read-back endpoint, so the webhook is the ONLY way an order
 * becomes paid. The URL therefore travels with every session: when the
 * gateway's Webhook URL is left empty we derive it from the redirect URL's own
 * origin, which is always this deployment, instead of creating a session that
 * can take the student's money and never report it back.
 */
export function resolveServerWebhook(
  config: KashierConfiguration,
  merchantRedirect: string,
): string | undefined {
  const configured = typeof config.serverWebhook === 'string' ? config.serverWebhook.trim() : '';
  let url = configured;
  if (!url) {
    try {
      url = `${new URL(merchantRedirect).origin}/api/payment/webhook?provider=kashier`;
    } catch {
      return undefined;
    }
  }
  if (config.gatewayId && !/[?&]gateway_id=/.test(url)) {
    url = appendGatewayIdToUrl(url, config.gatewayId);
  }
  return url;
}

function fromMajorUnits(amount: number | string | null | undefined): number {
  const value = typeof amount === 'string' ? Number(amount) : amount;
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export class KashierAdapter implements PaymentGateway {
  readonly provider = 'kashier';
  readonly capabilities = CAPABILITIES;

  listMethods(_credentials: GatewayCredentials, configuration?: GatewayConfiguration): PaymentMethodId[] {
    const allowed = asConfig(configuration).allowedMethods;
    if (typeof allowed === 'string' && allowed.trim()) {
      return allowed.split(',').map((m) => m.trim()).filter(Boolean) as PaymentMethodId[];
    }
    return ['card', 'wallet'];
  }

  parsePaymentReference(reference: string): string | null {
    const [head] = reference.split(':');
    return head || null;
  }

  paymentMethodFromData(data: unknown): StoredPaymentMethod | undefined {
    const payload = data as { method?: string; card?: { cardInfo?: { maskedCard?: string } } } | undefined;
    const method = payload?.method?.toLowerCase();
    if (!method) return undefined;
    const kind: StoredPaymentMethod['kind'] = method === 'card' ? 'card' : 'wallet';
    const masked = payload?.card?.cardInfo?.maskedCard;
    return masked ? { kind, masked } : { kind };
  }

  async createPayment(
    input: CreatePaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<CreatePaymentResult> {
    const creds = credentials as unknown as KashierCredentials;
    const config = asConfig(configuration);

    if (!creds?.secretKey || !creds?.apiKey || !creds?.merchantId) {
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'kashier',
        orderId: input.orderId,
        success: false,
        errorCode: 'MISSING_CREDENTIALS',
        message: 'Kashier adapter called with missing secretKey / apiKey / merchantId',
      });
      return {
        success: false,
        provider: 'kashier',
        metadata: { errorCode: 'MISSING_CREDENTIALS', message: 'بيانات اعتماد كاشير غير مكتملة — المفتاح السري و api-key ومعرّف التاجر مطلوبة' },
      };
    }

    const merchantRedirect = input.redirectUrl || config.merchantRedirect;
    if (!merchantRedirect) {
      return {
        success: false,
        provider: 'kashier',
        metadata: { errorCode: 'MISSING_REDIRECT_URL', message: 'رابط الرجوع بعد الدفع غير مضبوط في إعدادات بوابة كاشير' },
      };
    }

    const body: Record<string, unknown> = {
      expireAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      maxFailureAttempts: 3,
      paymentType: 'credit',
      // Major units, as a string: 350.00 EGP is "350.00". Sending 35000 makes
      // Kashier's page show 35,000.00 and charge 35,000 EGP.
      amount: toMajorUnitString(input.amount),
      currency: input.currency || 'EGP',
      order: input.orderId,
      merchantRedirect,
      display: config.display ?? 'ar',
      type: 'one-time',
      allowedMethods: config.allowedMethods || 'card,wallet',
      merchantId: creds.merchantId,
      description: input.description || DEFAULT_DESCRIPTION,
      // The hosted page wears the platform's own colours: without these it
      // renders in Kashier's green on a grey page, which reads as a different
      // product inside our sheet.
      brandColor: config.brandColor || DEFAULT_BRAND_COLOR,
      iframeBackgroundColor: config.iframeBackgroundColor || DEFAULT_CHECKOUT_BACKGROUND,
      defaultMethod: config.defaultMethod || 'card',
    };
    const serverWebhook = resolveServerWebhook(config, merchantRedirect);
    if (serverWebhook) body.serverWebhook = serverWebhook;
    if (input.customerEmail) body.customer = { email: input.customerEmail, reference: input.orderId };

    const startedAt = Date.now();
    try {
      const session = await createPaymentSession(body, creds, config);
      const sessionUrl = typeof session.sessionUrl === 'string' ? session.sessionUrl : undefined;
      if (!sessionUrl) {
        return {
          success: false,
          provider: 'kashier',
          metadata: { errorCode: 'NO_SESSION_URL', message: 'كاشير لم يُرجع رابط صفحة الدفع — تحقق من إعدادات البوابة' },
        };
      }
      logPaymentEvent({
        level: 'info',
        operation: 'createPayment',
        provider: 'kashier',
        orderId: input.orderId,
        success: true,
        paymentReference: session._id ?? input.orderId,
        message: `Kashier session created for order ${input.orderId}`,
        durationMs: Date.now() - startedAt,
      });
      return {
        success: true,
        provider: 'kashier',
        paymentReference: session._id ?? input.orderId,
        providerOrderReference: input.orderId,
        checkoutUrl: sessionUrl,
        metadata: {
          sessionId: session._id ?? null,
          orderReference: input.orderId,
          // The iframe URL is built per environment, so the mode travels with
          // the session instead of being guessed from the build.
          mode: config.mode === 'test' ? 'test' : 'live',
        },
      };
    } catch (error) {
      const apiError = error instanceof KashierApiError ? error : null;
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'kashier',
        orderId: input.orderId,
        success: false,
        errorCode: apiError ? `KASHIER_${apiError.status}` : 'KASHIER_NETWORK',
        message: `Kashier session failed: ${error instanceof Error ? error.message : 'unknown'}`,
        durationMs: Date.now() - startedAt,
      });
      return {
        success: false,
        provider: 'kashier',
        metadata: {
          errorCode: apiError ? `KASHIER_${apiError.status}` : 'KASHIER_NETWORK',
          message: `فشل إنشاء جلسة دفع كاشير: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`,
        },
      };
    }
  }

  // ─── Provider hooks for the shared payment routes ───

  /** Kashier sends our order id back as `merchantOrderId` on the redirect. */
  extractRedirectOrderRef(params: Record<string, string>): string | null {
    const ref = (params.merchantOrderId ?? '').trim();
    return ref.length > 0 ? ref : null;
  }

  /**
   * The redirect back from Kashier's hosted page.
   *
   * Kashier signs the params it appends with the Payment API Key and returns
   * the result as `signature` — the same key that signs the webhook. Only that
   * signature is trusted here: `payment_callback`, the course name and the
   * amount label are ours and prove nothing, and the amount and currency are
   * checked against the order by the caller before anything is activated.
   */
  async verifyRedirect(
    params: Record<string, string>,
    credentials: GatewayCredentials,
  ): Promise<RedirectVerificationResult> {
    const creds = credentials as unknown as KashierCredentials;
    const empty: RedirectVerificationResult = {
      valid: false,
      successful: false,
      providerOrderRef: '',
      transactionRef: '',
      amountCents: 0,
    };
    if (!creds?.apiKey) return empty;
    const orderRef = this.extractRedirectOrderRef(params);
    if (!orderRef) return empty;

    // Our own labels ride along on the return URL. A signature is accepted only
    // when it covers every param of the set being verified, so trying both the
    // full set and the gateway's own set never lets a tampered value through.
    const ours = new Set(['payment_callback', 'c', 'a']);
    const withoutSignature = Object.fromEntries(
      Object.entries(params).filter(([key]) => key !== 'signature'),
    );
    const gatewayOnly = Object.fromEntries(
      Object.entries(withoutSignature).filter(([key]) => !ours.has(key)),
    );
    const signed = [gatewayOnly, withoutSignature].some((set) =>
      matchesKashierSignature(set, Object.keys(set), creds.apiKey, params.signature),
    );
    if (!signed) return empty;

    const amountMajor = Number(params.amount);
    return {
      valid: true,
      // `paymentStatus` is the gateway's own verdict; the `payment_callback`
      // marker we added to the return URL is never read here.
      successful: (params.paymentStatus ?? '').toUpperCase() === 'SUCCESS',
      providerOrderRef: orderRef,
      transactionRef: (params.transactionId ?? '').trim(),
      amountCents: Number.isFinite(amountMajor) ? Math.round(amountMajor * 100) : 0,
      currency: params.currency || undefined,
    };
  }

  /**
   * PUT /v3/payment/refund/{orderId} — repay part or all of a paid order.
   *
   * Kashier answers SUCCESS (the processor took it), PENDING (initiated, waiting
   * on the processor) or FAILURE (not processed, and the merchant balance is
   * credited back). A refund never exceeds the original transaction and draws on
   * the available balance.
   */
  async refundPayment(
    input: RefundInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<RefundResult> {
    const creds = credentials as unknown as KashierCredentials;
    const config = asConfig(configuration);
    // Kashier's refund endpoint takes ITS order id (`orderId` in its own
    // payloads), not our merchant order id. The webhook delivered it and the
    // activation stored it in raw_payload; when it is missing, ask Kashier for
    // the order and take its id rather than sending ours into the path.
    let kashierOrderId = String(
      (input.metadata?.kashierOrderId as string | undefined) ?? '',
    ).trim();
    if (!kashierOrderId) {
      const merchantRef = String(
        (input.metadata?.merchantOrderRef as string | undefined) ??
          (input.metadata?.providerOrderId as string | undefined) ??
          input.paymentReference ??
          '',
      ).trim();
      if (merchantRef && creds?.secretKey) {
        const found = await searchOrdersByMerchantOrder(merchantRef, creds, config).catch(() => null);
        const match = (Array.isArray(found?.data) ? found.data : []).find(
          (o) => String(o.merchantOrderId ?? '').toLowerCase() === merchantRef.toLowerCase(),
        );
        kashierOrderId = String(match?.orderId ?? '').trim();
      }
    }
    if (!kashierOrderId) {
      throw new PaymentVerificationFailedError('kashier', 'Missing Kashier order id for refund');
    }
    if (!(input.amount > 0)) {
      throw new PaymentVerificationFailedError('kashier', 'Invalid refund amount');
    }

    const raw = (await refundOrder(
      kashierOrderId,
      {
        apiOperation: 'REFUND',
        ...(input.reason ? { reason: input.reason } : {}),
        transaction: { amount: input.amount },
      },
      creds,
      config,
    )) as { status?: string; transactionId?: string; messages?: { en?: string; ar?: string } };

    const status = String(raw?.status ?? '').toUpperCase();
    const mapped: RefundResult['status'] = status === 'SUCCESS' ? 'completed' : status === 'PENDING' ? 'pending' : 'failed';

    logPaymentEvent({
      level: mapped === 'failed' ? 'error' : 'info',
      operation: 'refundPayment',
      provider: 'kashier',
      success: mapped !== 'failed',
      errorCode: mapped === 'failed' ? 'KASHIER_REFUND_FAILED' : undefined,
      message: mapped === 'failed' ? `Kashier refund answered ${status || 'no status'}` : undefined,
    });

    return {
      success: mapped !== 'failed',
      refundReference: raw?.transactionId ? String(raw.transactionId) : undefined,
      amount: input.amount,
      status: mapped,
      metadata: { providerStatus: status || null, message: raw?.messages?.ar ?? raw?.messages?.en ?? null },
    };
  }

  /**
   * Kashier's own record of the session's payment (GET
   * /v3/payment/sessions/{id}/payment). The webhook is still the primary
   * signal; this is what settles an order whose webhook never arrived.
   *
   * The answer is `{ message, data: { … } }` — see KashierSessionPaymentData
   * in ./types for the documented shape this reads.
   */
  async verifyPayment(
    input: VerifyPaymentInput,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<VerifyPaymentResult> {
    const creds = credentials as unknown as KashierCredentials;
    const config = asConfig(configuration);
    const sessionId = (input.paymentReference ?? '').trim();
    if (!creds?.secretKey || !sessionId) {
      return {
        success: false,
        status: 'pending',
        amount: 0,
        currency: 'EGP',
        metadata: { readbackFailed: true, message: 'قراءة حالة الجلسة تحتاج المفتاح السري ومعرّف الجلسة' },
      };
    }
    try {
      // Kashier answers with an envelope: { message, data: { sessionId, status,
      // merchantOrderId, amount, currency, orderId, … } }. The status lives
      // inside `data` — reading it off the envelope made this return 'pending'
      // for every session, paid or not.
      const response = await getPaymentSessionPayment(sessionId, creds, config);
      const payment = response?.data;
      if (!payment || typeof payment !== 'object') {
        // An answer we cannot read is not a pending session: the caller has to
        // treat it exactly like a request that never came back.
        logPaymentEvent({
          level: 'warn',
          operation: 'verifyPayment',
          provider: 'kashier',
          success: false,
          errorCode: 'KASHIER_UNREADABLE_SESSION',
          message: 'Kashier read-back answered without a session document',
        });
        return {
          success: false,
          status: 'pending',
          amount: 0,
          currency: 'EGP',
          metadata: {
            readbackFailed: true,
            message: 'قراءة حالة الدفع من كاشير رجعت بدون بيانات الجلسة — ستأتي الحالة من الـ webhook',
            sessionId,
          },
        };
      }
      const raw = String(payment.status ?? '').toUpperCase();
      const status: VerifyPaymentResult['status'] =
        raw === 'SUCCESS' ? 'paid' : raw === 'FAILURE' ? 'failed' : 'pending';
      // data.orderId is the gateway's own order id, and it is the string "NA"
      // until the session has a payment. "NA" is not an id: storing it sends a
      // refund at an order that does not exist.
      const gatewayOrderId = typeof payment.orderId === 'string' ? payment.orderId.trim() : '';
      const usableOrderId = gatewayOrderId && gatewayOrderId.toUpperCase() !== 'NA' ? gatewayOrderId : null;
      return {
        success: status === 'paid',
        status,
        amount: fromMajorUnits(payment.amount),
        currency: typeof payment.currency === 'string' && payment.currency ? payment.currency : 'EGP',
        // The documented session document carries no transaction id; the webhook
        // is where that comes from.
        metadata: {
          source: 'kashier-session-readback',
          sessionId,
          orderReference: input.providerOrderReference ?? null,
          merchantOrderId:
            typeof payment.merchantOrderId === 'string' && payment.merchantOrderId
              ? payment.merchantOrderId
              : (input.providerOrderReference ?? null),
          // The gateway's own order id: refunds address the order by this, not
          // by our merchant reference.
          ...(usableOrderId ? { kashierOrderId: usableOrderId } : {}),
        },
      };
    } catch (error) {
      const apiError = error instanceof KashierApiError ? error : null;
      logPaymentEvent({
        level: 'warn',
        operation: 'verifyPayment',
        provider: 'kashier',
        success: false,
        errorCode: apiError ? `KASHIER_${apiError.status}` : 'KASHIER_NETWORK',
        message: `Kashier read-back failed: ${error instanceof Error ? error.message : 'unknown'}`,
      });
      return {
        success: false,
        status: 'pending',
        amount: 0,
        currency: 'EGP',
        metadata: {
          // Not the same as "Kashier says pending": we never got an answer, so
          // the caller must not treat this as a live session.
          readbackFailed: true,
          message: 'تعذّر قراءة حالة الدفع من كاشير الآن — ستأتي الحالة من الـ webhook',
          sessionId,
        },
      };
    }
  }

  /**
   * Kashier's own record for an order we created (GET /v3/payment/orders).
   *
   * This is what the periodic reconcile asks when a webhook never arrived. It
   * keys on the merchant order id WE sent, which is already stored on the order
   * as `provider_order_ref`, so no session id has to be kept anywhere.
   *
   * A declined attempt is still a stored transaction inside an HTTP 200, so the
   * order-level status decides: only CAPTURED plus a successful `pay` operation
   * counts as money received. Anything else is reported as not successful (and
   * `pending` while Kashier still considers the order undecided), which keeps
   * the caller from activating on a declined payment.
   */
  async listTransactions(
    providerOrderRef: string,
    credentials: GatewayCredentials,
    configuration?: GatewayConfiguration,
  ): Promise<ProviderTransaction[]> {
    const creds = credentials as unknown as KashierCredentials;
    const config = asConfig(configuration);
    const reference = (providerOrderRef ?? '').trim();
    if (!creds?.secretKey || !reference) return [];

    const response = await searchOrdersByMerchantOrder(reference, creds, config);
    const orders = Array.isArray(response?.data) ? response.data : [];
    const wanted = reference.toLowerCase();
    const order =
      orders.find((o) => String(o.merchantOrderId ?? '').toLowerCase() === wanted);
    if (!order) return [];

    const orderStatus = String(order.status ?? '').toUpperCase();
    const orderPaid = orderStatus === 'CAPTURED';
    const orderUndecided = orderStatus === 'INITIATED' || orderStatus === 'AUTHORIZED';
    // The documented order payload does not promise amount/currency at the
    // order level, so fall back to the transaction's own figures and never let
    // a missing one turn into NaN.
    const firstTx = Array.isArray(order.transactions) ? order.transactions[0] : undefined;
    const orderAmount = order.amount ?? firstTx?.amount;
    const amountCents = Number.isFinite(fromMajorUnits(orderAmount))
      ? Math.round(fromMajorUnits(orderAmount) * 100)
      : 0;
    const currency =
      (typeof order.currency === 'string' && order.currency)
        ? order.currency
        : (typeof firstTx?.currency === 'string' && firstTx.currency ? firstTx.currency : 'EGP');
    const merchantOrderId = typeof order.merchantOrderId === 'string' ? order.merchantOrderId : reference;
    const orderId = typeof order.orderId === 'string' ? order.orderId : reference;

    const transactions = Array.isArray(order.transactions) ? order.transactions : [];
    const mapped: ProviderTransaction[] = transactions.map((tx) => {
      const operation = String(tx.operation ?? 'pay').toLowerCase();
      const txStatus = String(tx.status ?? '').toUpperCase();
      return {
        id: String(tx.transactionId ?? orderId),
        success: orderPaid && operation === 'pay' && txStatus === 'SUCCESS',
        pending: orderUndecided,
        amountCents,
        currency,
        merchantOrderId,
        sourceData: {
          orderStatus,
          operation: tx.operation ?? null,
          transactionStatus: tx.status ?? null,
          responseCode: tx.transactionResponseCode ?? null,
        },
      };
    });

    // Some orders come back without a transaction array: the order-level status
    // is then the only thing Kashier tells us, so report it as one transaction.
    if (mapped.length === 0) {
      return [
        {
          id: orderId,
          success: orderPaid,
          pending: orderUndecided,
          amountCents,
          currency,
          merchantOrderId,
          sourceData: { orderStatus },
        },
      ];
    }
    return mapped;
  }

  async handleWebhook(
    input: WebhookInput,
    credentials: GatewayCredentials,
  ): Promise<WebhookResult> {
    const creds = credentials as unknown as KashierCredentials;
    if (!creds?.apiKey) {
      logPaymentEvent({
        level: 'error',
        operation: 'handleWebhook',
        provider: 'kashier',
        success: false,
        errorCode: 'MISSING_CREDENTIALS',
        message: 'Kashier webhook received but apiKey (Payment API Key) is missing',
      });
      return { success: false, provider: 'kashier', status: 'pending', metadata: { message: 'مفتاح الـ API غير محفوظ' } };
    }

    let payload: KashierWebhookPayload;
    try {
      payload = JSON.parse(input.rawBody) as KashierWebhookPayload;
    } catch {
      return { success: false, provider: 'kashier', status: 'pending', metadata: { message: 'Invalid JSON body' } };
    }

    const data = payload.data ?? {};
    const signatureKeys = Array.isArray(data.signatureKeys) ? data.signatureKeys : [];
    const header = input.headers['x-kashier-signature'] ?? input.headers['X-Kashier-Signature'];
    const valid = verifyKashierSignature(
      data as unknown as Record<string, unknown>,
      signatureKeys,
      creds.apiKey,
      header,
    );

    if (!valid) {
      logPaymentEvent({
        level: 'error',
        operation: 'handleWebhook',
        provider: 'kashier',
        success: false,
        orderId: data.merchantOrderId,
        errorCode: 'WEBHOOK_VERIFICATION_FAILED',
        message: `Kashier signature mismatch for merchantOrderId=${data.merchantOrderId ?? 'unknown'}`,
      });
      return {
        success: false,
        provider: 'kashier',
        orderId: data.merchantOrderId,
        status: 'pending',
        metadata: { message: 'signature mismatch' },
      };
    }

    const event = payload.event ?? '';
    const txStatus = (data.status ?? '').toUpperCase();
    // `event` alone is never success — data.status decides.
    const status = txStatus === 'SUCCESS'
      ? (event === 'refund' || event === 'partial_refund' || event === 'reversal' ? 'refunded' : 'paid')
      : txStatus === 'FAILURE'
        ? 'failed'
        : 'pending';

    logPaymentEvent({
      level: 'info',
      operation: 'handleWebhook',
      provider: 'kashier',
      orderId: data.merchantOrderId,
      success: true,
      paymentReference: data.transactionId,
      message: `Kashier webhook ${event || '(no event)'} → ${status}`,
    });

    return {
      success: true,
      provider: 'kashier',
      orderId: data.merchantOrderId,
      status,
      amount: fromMajorUnits(data.amount),
      currency: data.currency || 'EGP',
      paymentReference: data.transactionId ?? data.orderReference,
      providerTransactionId: data.transactionId,
      paidAt: status === 'paid' ? new Date().toISOString() : undefined,
      metadata: {
        event,
        // A refund event that Kashier rejects still arrives as a refund;
        // without this the webhook cannot tell it from an ordinary failed
        // payment and the refund row stays pending forever.
        ...(event === 'refund' || event === 'partial_refund' || event === 'reversal'
          ? {
              kind: 'refund' as const,
              // The gateway's own refund id, so a rejected refund can be matched
              // to the exact refund row instead of the newest pending one.
              providerRefundId: data.transactionId ?? null,
            }
          : {}),
        kashierOrderId: data.kashierOrderId,
        orderReference: data.orderReference,
        method: data.method,
        transactionStatus: data.status,
      },
    };
  }

  /**
   * Kashier's public reference has no key-probe endpoint, so this only checks
   * that the three values look like the keys the dashboard issues. The first
   * real call is the first payment.
   */
  async testConnection(credentials: GatewayCredentials): Promise<GatewayConnectionTestResult> {
    const creds = credentials as unknown as KashierCredentials;
    const testedAt = new Date().toISOString();
    const missing: string[] = [];
    if (!creds?.secretKey) missing.push('المفتاح السري');
    if (!creds?.apiKey) missing.push('مفتاح الـ API');
    if (!creds?.merchantId) missing.push('معرّف التاجر');
    if (missing.length > 0) {
      return {
        success: false,
        provider: 'kashier',
        message: `ناقص: ${missing.join('، ')}`,
        testedAt,
      };
    }
    return {
      success: true,
      provider: 'kashier',
      message: 'المفاتيح محفوظة — كاشير لا يوفّر فحص اتصال مباشر، والتحقق الفعلي يحدث مع أول عملية دفع',
      testedAt,
      details: { checkedAgainstApi: false },
    };
  }
}

export const kashierAdapter = new KashierAdapter();
