import { supabaseServer } from '@/lib/supabase-server';

/**
 * Everything a reviewer needs to decide on a refund request, in one batch:
 * the purchase it belongs to, the gateway transaction the student sees on their
 * receipt, the course and student codes, and how the money was paid.
 *
 * The transaction code is resolved exactly like the student receipt does
 * (`resolveTransactionCode`): the numeric head of the paid payment row's
 * provider_payment_id, else the order's own provider reference. That is the
 * number a student reads back over the phone, so search matches it.
 */
export interface RefundRequestBase {
  id: string;
  order_id: string;
  student_id: string;
  subject_id: string | null;
  teacher_id?: string | null;
  /** The ledger row the money comes back from (saved when the request was made). */
  ledger_id?: string | null;
  reason: string | null;
  status: string;
  created_at: string;
  reviewed_at?: string | null;
  review_note?: string | null;
}

export interface RefundRequestDetail extends RefundRequestBase {
  student_name: string | null;
  student_code: string | null;
  subject_name: string | null;
  subject_code: string | null;
  amount: number | null;
  currency: string | null;
  payment_method: string | null;
  order_ref: string | null;
  order_status: string | null;
  order_created_at: string | null;
  paid_at: string | null;
  activated_at: string | null;
  plan_days: number | null;
  tx_code: string | null;
}

const uniq = <T,>(xs: T[]) => Array.from(new Set(xs.filter(Boolean))) as string[];

/** The visible transaction number for one payment row. */
function txOf(providerPaymentId: string | null | undefined): string | null {
  if (!providerPaymentId) return null;
  const head = providerPaymentId.trim().split(':')[0];
  return /^[0-9]{5,}$/.test(head) ? head : providerPaymentId.trim() || null;
}

export async function enrichRefundRequests(rows: RefundRequestBase[]): Promise<RefundRequestDetail[]> {
  if (rows.length === 0) return [];

  const studentIds = uniq(rows.map((r) => r.student_id));
  const subjectIds = uniq(rows.map((r) => r.subject_id ?? ''));
  const orderIds = uniq(rows.map((r) => r.order_id));

  const [students, subjects, orders] = await Promise.all([
    studentIds.length
      ? supabaseServer.from('users').select('id, name, student_code').in('id', studentIds)
      : Promise.resolve({ data: [] }),
    subjectIds.length
      ? supabaseServer.from('subjects').select('id, name, join_code').in('id', subjectIds)
      : Promise.resolve({ data: [] }),
    orderIds.length
      ? supabaseServer
          // `orders` has no payment_method_id column (it carries gateway_id), and
          // asking for one made PostgREST fail the whole select, which is why every
          // order-derived field used to come back empty.
          .from('orders')
          .select('id, amount, grand_total, currency, provider_order_ref, status, created_at, paid_at, activated_at, gateway_id, plan_duration_days')
          .in('id', orderIds)
      : Promise.resolve({ data: [] }),
  ]);

  const orderRows = (orders.data ?? []) as Array<{
    id: string; amount: number | string | null; grand_total: number | string | null; currency: string | null;
    provider_order_ref: string | null; status: string | null; created_at: string | null;
    paid_at: string | null; activated_at: string | null;
    gateway_id: string | null; plan_duration_days: number | null;
  }>;

  const gatewayIds = uniq(orderRows.map((o) => o.gateway_id ?? ''));
  const [methods, payments] = await Promise.all([
    gatewayIds.length ? supabaseServer.from('payment_gateways').select('id, display_name, provider').in('id', gatewayIds) : Promise.resolve({ data: [] }),
    orderIds.length
      ? supabaseServer
          .from('payments')
          .select('order_id, provider_payment_id, status, created_at')
          .in('order_id', orderIds)
          .eq('status', 'paid')
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: [] }),
  ]);

  const studentName = new Map(((students.data ?? []) as Array<{ id: string; name: string | null; student_code: string | null }>).map((s) => [s.id, s]));
  const subjectInfo = new Map(((subjects.data ?? []) as Array<{ id: string; name: string | null; join_code: string | null }>).map((s) => [s.id, s]));
  const methodName = new Map<string, string>();
  for (const m of (methods.data ?? []) as Array<{ id: string; display_name: string | null; provider: string | null }>) {
    const label = m.display_name ?? m.provider;
    if (label) methodName.set(m.id, label);
  }
  const orderById = new Map(orderRows.map((o) => [o.id, o]));

  const txByOrder = new Map<string, string>();
  const paidAtByOrder = new Map<string, string>();
  for (const p of (payments.data ?? []) as Array<{ order_id: string; provider_payment_id: string | null; created_at: string | null }>) {
    if (p.created_at && !paidAtByOrder.has(p.order_id)) paidAtByOrder.set(p.order_id, p.created_at);
    if (txByOrder.has(p.order_id)) continue; // newest first
    const tx = txOf(p.provider_payment_id);
    if (tx) txByOrder.set(p.order_id, tx);
  }

  return rows.map((r) => {
    const o = orderById.get(r.order_id);
    const s = studentName.get(r.student_id);
    const sub = r.subject_id ? subjectInfo.get(r.subject_id) : undefined;
    const fallbackRef = o?.provider_order_ref != null ? String(o.provider_order_ref) : null;
    return {
      ...r,
      student_name: s?.name ?? null,
      student_code: s?.student_code ?? null,
      subject_name: sub?.name ?? null,
      subject_code: sub?.join_code ?? null,
      amount: o?.amount != null ? Number(o.amount) : o?.grand_total != null ? Number(o.grand_total) : null,
      currency: o?.currency ?? null,
      payment_method: o?.gateway_id ? methodName.get(o.gateway_id) ?? null : null,
      order_ref: fallbackRef,
      order_status: o?.status ?? null,
      order_created_at: o?.created_at ?? null,
      paid_at: o?.paid_at ?? paidAtByOrder.get(r.order_id) ?? null,
      activated_at: o?.activated_at ?? null,
      plan_days: o?.plan_duration_days ?? null,
      tx_code: txByOrder.get(r.order_id) ?? fallbackRef,
    };
  });
}
