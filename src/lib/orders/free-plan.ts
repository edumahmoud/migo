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

/** The exact arguments the activation RPC receives for a free plan. */
export function freeActivationPayload(input: FreeActivationInput): FreeActivationPayload {
  const days = Number(input.periodDays);
  const periodDays = Number.isFinite(days) && days > 0 ? Math.trunc(days) : 30;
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
    p_period_days: periodDays,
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
 * A free order that was activated says so. The "waiting for activation" copy is
 * kept only for the case it still describes: a free order that exists but was
 * not activated.
 */
export function ordersMessage(
  createdOrders: readonly CreatedOrderSummary[],
  skippedOrders: readonly SkippedOrderSummary[],
): string {
  if (createdOrders.length === 0 && skippedOrders.length > 0) {
    const isAllFree = skippedOrders.every((o) => Number(o.amount ?? 0) === 0);
    return isAllFree
      ? 'لديك طلبات معلّقة بالفعل لهذه المقررات — تم حجزها بانتظار تفعيل الوكيل/المدرس. لا يمكنك إعادة الحجز حتى يتم التفعيل أو الإلغاء.'
      : 'لديك طلبات قيد الدفع بالفعل — يمكنك إتمام الدفع الآن أو إلغاؤها لإعادة المحاولة.';
  }
  if (createdOrders.some((o) => o.free && o.activated)) {
    return 'تم تفعيل المقررات المجانية فورًا — تقدر تفتحها من صفحة مقرراتك الآن.';
  }
  if (createdOrders.some((o) => o.free)) {
    return 'تم حجز الطلبات المجانية بنجاح — في انتظار تفعيل الوكيل/المدرس. لا يمكنك إعادة الحجز حتى يتم التفعيل أو الإلغاء.';
  }
  if (createdOrders.some((o) => o.status === 'pending')) {
    return 'تم إنشاء الطلبات. سيتم تفعيل المقررات بعد موافقة الوكيل/المدرس أو بعد إتمام الدفع.';
  }
  return 'تم إنشاء الطلبات بنجاح.';
}
