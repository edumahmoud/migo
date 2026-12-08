/**
 * Record a second, different charge on an order that is already paid.
 *
 * The student keeps the subscription from the first charge; the second one is
 * money taken for something they already own. This writes one append-only
 * event and tells the admins — it never refunds, never touches
 * `financial_ledger`, and never changes an existing row.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { duplicateChargeEventKey, isDifferentCharge } from '@/lib/payment/duplicate-charge';

export interface DuplicateChargeInput {
  orderId: string;
  provider: string;
  providerTransactionId?: string | null;
  amount?: number;
  currency?: string | null;
  gatewayId?: string | null;
  occurredAt?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordDuplicateChargeIfAny(
  input: DuplicateChargeInput,
): Promise<{ recorded: boolean; reason?: string }> {
  const txnId = (input.providerTransactionId ?? '').trim();
  if (!txnId) return { recorded: false, reason: 'no_transaction_id' };

  // What has already been booked for this order — the shape the webhook wrote
  // (`<txn>:<orderId>` for a session, the bare txn for a single order).
  const { data: paidRows, error: paidErr } = await supabaseServer
    .from('payments')
    .select('provider_payment_id')
    .eq('order_id', input.orderId);
  if (paidErr) return { recorded: false, reason: `payments_read_failed:${paidErr.message}` };

  const recordedIds = (paidRows ?? []).map(
    (r) => (r as { provider_payment_id?: string | null }).provider_payment_id,
  );
  if (!isDifferentCharge(txnId, recordedIds, input.orderId)) {
    return { recorded: false, reason: 'same_charge' };
  }

  const { data: order } = await supabaseServer
    .from('orders')
    .select('student_id, subject_id, currency')
    .eq('id', input.orderId)
    .maybeSingle();
  const ord = order as { student_id?: string; subject_id?: string; currency?: string } | null;

  const amountCents = Math.max(0, Math.round((Number(input.amount) || 0) * 100));
  const provider = (input.provider || 'unknown').toLowerCase();

  const { error: insertErr } = await supabaseServer.from('financial_events').insert({
    event_type: 'payment.duplicate_charge_detected',
    source: 'webhook',
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    idempotency_key: duplicateChargeEventKey(provider, txnId, input.orderId),
    order_id: input.orderId,
    student_id: ord?.student_id ?? null,
    subject_id: ord?.subject_id ?? null,
    gateway_id: input.gatewayId ?? null,
    provider,
    provider_txn_id: txnId,
    amount_cents: amountCents,
    currency: (input.currency ?? ord?.currency ?? 'EGP').slice(0, 3).toUpperCase(),
    status: 'detected',
    note: 'دفعة ثانية ناجحة على طلب مدفوع بالفعل — تحتاج مراجعة بشرية (لا استرداد تلقائي).',
    metadata: { ...(input.metadata ?? {}), recorded_payment_ids: recordedIds },
  });

  if (insertErr) {
    // A duplicate event (same txn) is the expected retry path, not a failure.
    const code = (insertErr as { code?: string }).code;
    if (code !== '23505') return { recorded: false, reason: `event_insert_failed:${insertErr.message}` };
    return { recorded: false, reason: 'already_recorded' };
  }

  // Tell the admins. A failed notification must not undo the record above.
  try {
    const { data: adminUsers } = await supabaseServer
      .from('users')
      .select('id')
      .in('role', ['admin', 'superadmin'])
      .limit(10);
    const adminIds = (adminUsers ?? []).map((u: { id: string }) => u.id);
    if (adminIds.length > 0) {
      const { notifyUsers } = await import('@/lib/notifications-service');
      await notifyUsers(
        adminIds,
        'system',
        'تنبيه: تحصيل مكرر على طلب مدفوع',
        `وصلت دفعة ناجحة ثانية لطلب مدفوع بالفعل. لم يتم تفعيل شيء إضافي ولم يُسترد أي مبلغ — راجع العملية في لوحة بايموب. معرّف الطلب: ${input.orderId.slice(0, 8)}… — رقم العملية: ${txnId}`,
        '/admin/financial',
      );
    }
  } catch (notifyErr) {
    console.warn('[duplicate-charge] notify failed (non-fatal):', (notifyErr as Error)?.message);
  }

  return { recorded: true };
}
