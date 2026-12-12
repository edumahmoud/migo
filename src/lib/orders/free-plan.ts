// =====================================================
// Free-plan activation: the payload sent to the activation RPC, and the message
// the student reads back.
//
// A zero-price plan is a grant, not a request: the order is created at amount 0
// and activated immediately with the plan's own number of days. The success
// copy must say that, and only when activation actually succeeded.
// =====================================================

export type FreeActivationInput = {
  orderId: string;
  currency: string;
  /** Days granted by the plan; the route falls back to 30 when the plan has none. */
  periodDays?: number | null;
  planId?: string | null;
  confirmedBy: string;
  now?: Date;
};

export type FreeActivationPayload = {
  p_order_id: string;
  p_provider_payment_id: string;
  p_amount: 0;
  p_currency: string;
  p_status: 'paid';
  p_raw_payload: { free_activation: true; activated_at: string; plan_id: string | null };
  p_confirmed_by: string;
  p_period_days: number;
};

/**
 * The exact arguments the activation RPC receives for a free plan.
 *
 * `periodDays` is passed through untouched: the route decides it with
 * `effectiveDurationDays ?? 30`, and this module must not second-guess that.
 */
export function freeActivationPayload(input: FreeActivationInput): FreeActivationPayload {
  return {
    p_order_id: input.orderId,
    p_provider_payment_id: `free_${input.orderId}`,
    p_amount: 0,
    p_currency: input.currency,
    p_status: 'paid',
    p_raw_payload: {
      free_activation: true,
      activated_at: (input.now ?? new Date()).toISOString(),
      plan_id: input.planId ?? null,
    },
    p_confirmed_by: input.confirmedBy,
    p_period_days: input.periodDays as number,
  };
}

export type CreatedOrderSummary = {
  amount?: number | string | null;
  status?: string | null;
  free?: boolean;
  activated?: boolean;
};

export type SkippedOrderSummary = { amount?: number | string | null };

/**
 * The message returned with the order-creation response.
 *
 * It reports each outcome that actually happened, so a mixed request never
 * hides the payment step and never claims activation for something that was
 * only queued or skipped.
 */
export function ordersMessage(
  createdOrders: readonly CreatedOrderSummary[],
  skippedOrders: readonly SkippedOrderSummary[],
  notAvailable = 0,
): string {
  const parts: string[] = [];

  const activatedFree = createdOrders.filter((o) => o.free && o.activated).length;
  const unactivatedFree = createdOrders.filter((o) => o.free && !o.activated).length;
  const paidPending = createdOrders.filter((o) => !o.free && o.status === 'pending').length;
  const skippedFree = skippedOrders.filter((o) => Number(o.amount ?? 0) === 0).length;
  const skippedPaid = skippedOrders.length - skippedFree;

  if (activatedFree > 0) parts.push('تم تفعيل المقررات المجانية فورًا، ويمكنك فتحها من صفحة مقرراتك الآن.');
  if (unactivatedFree > 0) parts.push('وهناك طلبات مجانية في انتظار تفعيل الوكيل أو المدرس.');
  if (paidPending > 0) parts.push('أما الطلبات المدفوعة فتحتاج إلى إتمام الدفع لتفعيل المقررات.');
  if (skippedFree > 0) parts.push('ولديك طلبات مجانية معلّقة بالفعل في انتظار التفعيل، ولا يمكنك إعادة الحجز حتى يتم التفعيل أو الإلغاء.');
  if (skippedPaid > 0) parts.push('ولديك طلبات قيد الدفع بالفعل، يمكنك إتمام الدفع الآن أو إلغاؤها لإعادة المحاولة.');

  if (parts.length > 0) return parts.join(' ');
  if (notAvailable > 0) return 'تعذّر تفعيل المقررات المطلوبة، حاول مرة أخرى.';
  return 'تم إنشاء الطلبات بنجاح.';
}
