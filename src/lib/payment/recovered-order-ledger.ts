// ============================================================
// Ledger booking for orders recovered by an activation fallback
// ============================================================
// A recovered order is one the RPC could not activate, so the fallback path
// wrote the enrollment and the payments row itself. The cron recovery path
// used to stop there: money collected, no financial_ledger row, so revenue
// stats and teacher payouts missed it. This books the same row the
// verify-after-redirect fallback writes.
// ============================================================

import {
  getEffectiveCommissionRate,
  calculateSharesFromOrderFees,
  OrderFeesSnapshotError,
} from '@/lib/payment/commission';

type LedgerClient = {
  from: (table: string) => any;
};

/** Commission helpers, injectable so the ledger shape can be tested without the DB. */
export interface LedgerCommissionDeps {
  getEffectiveCommissionRate: typeof getEffectiveCommissionRate;
  calculateSharesFromOrderFees: typeof calculateSharesFromOrderFees;
  OrderFeesSnapshotError: typeof OrderFeesSnapshotError;
}

const defaultDeps: LedgerCommissionDeps = {
  getEffectiveCommissionRate,
  calculateSharesFromOrderFees,
  OrderFeesSnapshotError,
};

export interface RecoveredOrder {
  id: string;
  student_id: string;
  subject_id: string;
  amount: number;
  base_amount?: number | null;
  grand_total?: number | null;
  currency: string;
  gateway_id?: string | null;
}

export type RecoveredLedgerResult =
  | { booked: true; paymentId: string; teacherId: string; splitSource: string }
  | { booked: false; reason: 'no_payment_row' | 'order_fees_invalid' | 'insert_failed'; message?: string };

/**
 * Inserts the financial_ledger row for an order activated by a fallback path.
 * Best effort: every failure is reported, never thrown, so activation stands.
 */
export async function bookRecoveredOrderLedger(
  client: LedgerClient,
  order: RecoveredOrder,
  providerPaymentId: string,
  logPrefix = '[recovered-order-ledger]',
  deps: LedgerCommissionDeps = defaultDeps
): Promise<RecoveredLedgerResult> {
  const { data: subjectRow } = await client
    .from('subjects')
    .select('teacher_id')
    .eq('id', order.subject_id)
    .maybeSingle();
  const teacherId =
    (subjectRow as { teacher_id: string } | null)?.teacher_id ?? '00000000-0000-0000-0000-000000000000';

  const commissionResolution = await deps.getEffectiveCommissionRate(teacherId);
  const commissionRate = commissionResolution.rate;

  const grossAmount = Number(order.grand_total ?? order.amount);
  const baseAmount = order.base_amount ?? null;

  let splitResult: Awaited<ReturnType<typeof calculateSharesFromOrderFees>> | undefined;
  try {
    splitResult = await deps.calculateSharesFromOrderFees(order.id, grossAmount, baseAmount, commissionRate);
  } catch (err) {
    if (err instanceof deps.OrderFeesSnapshotError) {
      console.warn(`${logPrefix} order_fees snapshot invalid`, { orderId: order.id, reason: err.reason });
      return { booked: false, reason: 'order_fees_invalid', message: err.reason };
    }
    throw err;
  }

  const { data: paymentRow } = await client
    .from('payments')
    .select('id')
    .eq('provider_payment_id', providerPaymentId)
    .maybeSingle();
  const paymentId = (paymentRow as { id: string } | null)?.id;
  if (!paymentId) {
    console.warn(`${logPrefix} no payments row for recovered order`, { orderId: order.id });
    return { booked: false, reason: 'no_payment_row' };
  }

  const insertPayload: Record<string, unknown> = {
    payment_id: paymentId,
    order_id: order.id,
    student_id: order.student_id,
    subject_id: order.subject_id,
    teacher_id: teacherId,
    gateway_id: order.gateway_id ?? null,
    provider_payment_id: providerPaymentId,
    currency: order.currency,
    gross_amount: splitResult.grossAmount,
    platform_share: splitResult.platformShare,
    teacher_share: splitResult.teacherShare,
    gateway_fee: 0,
    net_amount: splitResult.netAmount,
    commission_rate: commissionRate,
    status: 'paid',
  };
  if (splitResult.kind === 'v88') {
    insertPayload.subscription_total = splitResult.subscriptionTotal;
    insertPayload.tax_amount = splitResult.taxAmount;
    insertPayload.other_fees_amount = splitResult.otherFeesAmount;
    insertPayload.gateway_fee = splitResult.gatewayFee;
    insertPayload.gateway_fee_teacher = splitResult.gatewayFeeTeacher;
    insertPayload.gateway_fee_platform = splitResult.gatewayFeePlatform;
    insertPayload.gateway_fee_mode = splitResult.gatewayFeeMode;
    insertPayload.fees_breakdown = splitResult.feesBreakdown;
  }

  const { error } = await client.from('financial_ledger').insert(insertPayload);
  if (error) {
    console.warn(`${logPrefix} financial_ledger insert failed (non-critical)`, { orderId: order.id, error: error.message });
    return { booked: false, reason: 'insert_failed', message: error.message };
  }

  console.info(`${logPrefix} financial_ledger row created for recovered order`, {
    orderId: order.id,
    paymentId,
    teacherShare: splitResult.teacherShare,
    splitSource: splitResult.kind,
  });
  return { booked: true, paymentId, teacherId, splitSource: splitResult.kind };
}
