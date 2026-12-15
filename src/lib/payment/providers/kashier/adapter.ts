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
import { verifyKashierRedirectSignature, verifyKashierSignature } from './hmac';
import { createPaymentSession, getPaymentSessionPayment, searchOrdersByMerchantOrder, refundOrder, KashierApiError } from './client';
import { GATEWAY_SESSION_TTL_MS } from '../../session-ttl';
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
      expireAt: new Date(Date.now() + GATEWAY_SESSION_TTL_MS).toISOString(),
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
      // undici's "fetch failed" says nothing on its own: the socket-level reason
      // lives in error.cause (ECONNRESET, UND_ERR_SOCKET, a TLS code, ...). Keep
      // it, so the next failure can be handed to the gateway's support as fact.
      const cause = (error as { cause?: unknown } | null)?.cause;
      const causeCode = cause && typeof cause === 'object' && 'code' in cause
        ? String((cause as { code?: unknown }).code ?? '')
        : '';
      const causeMessage = cause instanceof Error
        ? cause.message
        : (typeof cause === 'string' ? cause : '');
      const causeDetail = [causeCode, causeMessage].filter(Boolean).join(': ');
      const reason = `${error instanceof Error ? error.message : 'unknown'}${causeDetail ? ` (${causeDetail})` : ''}`;
      logPaymentEvent({
        level: 'error',
        operation: 'createPayment',
        provider: 'kashier',
        orderId: input.orderId,
        success: false,
        errorCode: apiError ? `KASHIER_${apiError.status}` : 'KASHIER_NETWORK',
        message: `Kashier session failed: ${reason}`,
        durationMs: Date.now() - startedAt,
      });
      return {
        success: false,
        provider: 'kashier',
        metadata: {
          errorCode: apiError ? `KASHIER_${apiError.status}` : 'KASHIER_NETWORK',
          message: `فشل إنشاء جلسة دفع كاشير: ${error instanceof Error ? error.message : 'خطأ غير معروف'}`,
          cause: causeDetail || undefined,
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

    // Kashier signs a fixed, ordered list of ten params and nothing else
    // (developers.kashier.io/docs/direct-api/hashing → "Signature"). Our own
    // labels (payment_callback, c, a) and `mode` are not in that list and prove
    // nothing; the amount and currency are checked against the order by the
    // caller. Every signed value is inside the payload, so a tampered one fails.
    if (!verifyKashierRedirectSignature(params, creds.apiKey, params.signature)) return empty;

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
    const kashierOrderId = String(
      (input.metadata?.kashierOrderId as string | undefined) ??
        input.metadata?.providerOrderId ??
        input.paymentReference ??
        '',
    ).trim();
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

    // Kashier's refund answer carries status, transactionId and messages, and in practice the
    // transactionId is often absent — the refund's own transaction id only exists in the order's
    // payment history. Without it we cannot point at the refund in their dashboard, so read the
    // history once and take the newest refund transaction. Best-effort: a failed lookup must not
    // turn a refund that succeeded into a failure.
    let refundReference = raw?.transactionId ? String(raw.transactionId) : undefined;
    if (!refundReference) {
      try {
        const history = await searchOrdersByMerchantOrder(kashierOrderId, creds, config);
        const orders = (history?.data ?? []) as Array<{ transactions?: Array<{ transactionId?: string; type?: string; creationDate?: string }> }>;
        const refundTrx = orders
          .flatMap((o) => (Array.isArray(o?.transactions) ? o.transactions : []))
          .filter((t) => String(t?.type ?? '').toLowerCase() === 'refund')
          .sort((a, b) => +new Date(b?.creationDate ?? 0) - +new Date(a?.creationDate ?? 0))[0];
        if (refundTrx?.transactionId) refundReference = String(refundTrx.transactionId);
      } catch { /* the refund stands; only the reference is missing */ }
    }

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
      refundReference,
      amount: input.amount,
      status: mapped,
      metadata: { providerStatus: status || null, message: raw?.messages?.ar ?? raw?.messages?.en ?? null },
    };
  }

  /**
   * Kashier's own record of the session's payment (GET
   * /v3/payment/sessions/{id}/payment). The webhook is still the primary
   * signal; this is what settles an order whose webhook never arrived.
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
        metadata: { message: 'قراءة حالة الجلسة تحتاج المفتاح السري ومعرّف الجلسة' },
      };
    }
    try {
      const payment = await getPaymentSessionPayment(sessionId, creds, config);
      const raw = String(payment?.status ?? '').toUpperCase();
      const status: VerifyPaymentResult['status'] =
        raw === 'SUCCESS' ? 'paid' : raw === 'FAILURE' ? 'failed' : 'pending';
      return {
        success: status === 'paid',
        status,
        amount: fromMajorUnits(payment?.amount),
        currency: typeof payment?.currency === 'string' && payment.currency ? payment.currency : 'EGP',
        providerTransactionId:
          typeof payment?.transactionId === 'string' ? payment.transactionId : undefined,
        metadata: {
          source: 'kashier-session-readback',
          sessionId,
          orderReference: input.providerOrderReference ?? null,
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
      orders.find((o) => String(o.merchantOrderId ?? '').toLowerCase() === wanted) ?? orders[0];
    if (!order) return [];

    const orderStatus = String(order.status ?? '').toUpperCase();
    const orderPaid = orderStatus === 'CAPTURED';
    const orderUndecided = orderStatus === 'INITIATED' || orderStatus === 'AUTHORIZED';
    const amountCents = Math.round(fromMajorUnits(order.amount) * 100);
    const currency = typeof order.currency === 'string' && order.currency ? order.currency : 'EGP';
    const merchantOrderId = typeof order.merchantOrderId === 'string' ? order.merchantOrderId : reference;
    const orderId = typeof order.orderId === 'string' ? order.orderId : reference;

    const transactions = Array.isArray(order.transactions) ? order.transactions : [];
    const mapped: ProviderTransaction[] = transactions.map((tx) => {
      const operation = String(tx.operation ?? 'pay').toLowerCase();
      const txStatus = String(tx.status ?? '').toUpperCase();
      // The order header can carry amount 0 even on a captured order; the transaction entry is
      // then the only place the real figure appears, so prefer it and fall back to the header.
      const txHasAmount = tx.amount !== undefined && tx.amount !== null && tx.amount !== '';
      const txAmountCents = txHasAmount
        ? Math.round(fromMajorUnits(tx.amount) * 100)
        : amountCents;
      const txCurrency = typeof tx.currency === 'string' && tx.currency ? tx.currency : currency;
      return {
        id: String(tx.transactionId ?? orderId),
        success: orderPaid && operation === 'pay' && txStatus === 'SUCCESS',
        pending: orderUndecided,
        amountCents: txAmountCents,
        currency: txCurrency,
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
