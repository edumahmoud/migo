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

// =====================================================
// One free activation per student per course.
//
// A zero-price plan is a grant the platform makes once. The claim is written to
// free_plan_claims, which nothing deletes when the enrollment expires or is removed,
// so the second attempt loses the unique constraint instead of starting a new free
// period. Teacher and admin grants never pass through here: they are not the free plan.
// =====================================================

export type FreeClaimInput = {
  studentId: string;
  subjectId: string;
  planId?: string | null;
};

type ClaimClient = {
  from: (table: string) => {
    insert: (row: Record<string, unknown>) => {
      select: (columns: string) => {
        maybeSingle: () => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
      };
    };
    update: (row: Record<string, unknown>) => {
      eq: (column: string, value: string) => Promise<{ error: { message?: string } | null }>;
    };
    delete: () => {
      eq: (column: string, value: string) => Promise<{ error: { message?: string } | null }>;
    };
  };
};

export type FreeClaimOutcome =
  | { kind: 'claimed'; claimId: string }
  | { kind: 'already_used' }
  | { kind: 'error'; message: string };

/** Take the one free activation for this student and course, or report that it is gone. */
export async function claimFreePlan(db: ClaimClient, input: FreeClaimInput): Promise<FreeClaimOutcome> {
  const { data, error } = await db
    .from('free_plan_claims')
    .insert({ student_id: input.studentId, subject_id: input.subjectId, plan_id: input.planId ?? null })
    .select('id')
    .maybeSingle();

  if (!error && data) return { kind: 'claimed', claimId: (data as { id: string }).id };
  // 23505 = unique_violation: this student already used the free plan on this course.
  if (error && (error.code === '23505' || /duplicate key|unique/i.test(error.message ?? ''))) {
    return { kind: 'already_used' };
  }
  return { kind: 'error', message: error?.message ?? 'claim failed' };
}

/** Attach the order to the claim, so the record points at what it produced. */
export async function attachFreeClaimOrder(db: ClaimClient, claimId: string, orderId: string): Promise<void> {
  await db.from('free_plan_claims').update({ order_id: orderId }).eq('id', claimId);
}

/**
 * Give the claim back when the activation itself failed. A student whose free seat did not
 * open must not lose their one activation to our error.
 */
export async function releaseFreeClaim(db: ClaimClient, claimId: string): Promise<void> {
  await db.from('free_plan_claims').delete().eq('id', claimId);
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
  if (unactivatedFree > 0) parts.push('وهناك طلبات مجانية في انتظار تفعيل الوكيل أو المعلم.');
  if (paidPending > 0) parts.push('أما الطلبات المدفوعة فتحتاج إلى إتمام الدفع لتفعيل المقررات.');
  if (skippedFree > 0) parts.push('ولديك طلبات مجانية معلّقة بالفعل في انتظار التفعيل، ولا يمكنك إعادة الحجز حتى يتم التفعيل أو الإلغاء.');
  if (skippedPaid > 0) parts.push('ولديك طلبات قيد الدفع بالفعل، يمكنك إتمام الدفع الآن أو إلغاؤها لإعادة المحاولة.');

  if (parts.length > 0) return parts.join(' ');
  if (notAvailable > 0) return 'تعذّر تفعيل المقررات المطلوبة، حاول مرة أخرى.';
  return 'تم إنشاء الطلبات بنجاح.';
}
