import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, getUserRole, authErrorResponse } from '@/lib/auth-helpers';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';

/**
 * GET /api/finance/purchase-detail?txn=<gatewayTxnId>   or   ?ledger=<ledgerId>
 *
 * One purchase = every ledger row that shares a gateway transaction id (or a single row
 * for cash / manual payments). Prices come from the database.
 *  - admin / superadmin: every course of the purchase.
 *  - teacher: only their own courses (never other teachers' rows).
 *  - registration agent: only the courses of the teacher the agent works under.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const role = await getUserRole(auth.user.id);
  if (role !== 'admin' && role !== 'superadmin' && role !== 'teacher' && role !== 'registration_agent') {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }
  const sp = request.nextUrl.searchParams;
  // Accept any gateway's transaction reference (Paymob digits, Kashier 'TX-…').
  const txn = gatewayTransactionRefFromReference(null, sp.get('txn'));
  const ledgerId = sp.get('ledger');
  if (!txn && !(ledgerId && /^[0-9a-f-]{36}$/i.test(ledgerId))) {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }

  const cols = 'id, status, order_id, payment_id, student_id, subject_id, teacher_id, gateway_id, provider_payment_id, gateway_order_id, currency, gross_amount, teacher_share, platform_share, gateway_fee, created_at';
  let q = supabaseServer.from('financial_ledger').select(cols);
  q = txn ? q.or(`provider_payment_id.eq.${txn},provider_payment_id.like.${txn}:%`) : q.eq('id', ledgerId as string);
  const { data, error } = await q.limit(50);
  if (error) return NextResponse.json({ success: false, error: 'تعذّر تحميل العملية' }, { status: 500 });
  type L = {
    id: string; status: string; order_id: string; payment_id: string; student_id: string; subject_id: string; teacher_id: string;
    gateway_id: string | null; provider_payment_id: string | null; gateway_order_id: string | null; currency: string; gross_amount: number; teacher_share: number;
    platform_share: number; gateway_fee: number; created_at: string;
  };
  const all = (data ?? []) as L[];
  let scopeTeacher: string | null = role === 'teacher' ? auth.user.id : null;
  if (role === 'registration_agent') {
    const { data: ag } = await supabaseServer.from('registration_agents').select('teacher_id').eq('user_id', auth.user.id).eq('is_active', true).maybeSingle();
    scopeTeacher = (ag as { teacher_id?: string } | null)?.teacher_id ?? '';
  }
  const rows = scopeTeacher !== null ? all.filter((r) => !!scopeTeacher && r.teacher_id === scopeTeacher) : all;
  if (rows.length === 0) return NextResponse.json({ success: false, error: 'العملية غير موجودة' }, { status: 404 });

  const subjectIds = [...new Set(rows.map((r) => r.subject_id))];
  const userIds = [...new Set(rows.flatMap((r) => [r.student_id, r.teacher_id]))];
  const gatewayIds = [...new Set(rows.map((r) => r.gateway_id).filter((g): g is string => !!g))];
  const [{ data: subs }, { data: users }, { data: refs }, { data: gateways }] = await Promise.all([
    supabaseServer.from('subjects').select('id, name').in('id', subjectIds),
    supabaseServer.from('users').select('id, name').in('id', userIds),
    supabaseServer.from('refunds').select('id, ledger_id, amount, mode, status, created_at, reason').in('ledger_id', all.map((r) => r.id)).order('created_at', { ascending: true }),
    gatewayIds.length > 0
      ? supabaseServer.from('payment_gateways').select('id, provider').in('id', gatewayIds)
      : Promise.resolve({ data: [] as { id: string; provider: string | null }[] }),
  ]);
  const gatewayProvider = new Map(((gateways ?? []) as { id: string; provider: string | null }[]).map((g) => [g.id, g.provider]));
  const subjectName = new Map(((subs ?? []) as { id: string; name: string }[]).map((s) => [s.id, s.name]));
  const userName = new Map(((users ?? []) as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const refunds = (refs ?? []) as { id: string; ledger_id: string; amount: number; mode: string; status: string; created_at: string; reason: string | null }[];
  const live = (s: string) => s === 'completed' || s === 'pending';
  const money = (n: number) => Math.round(n * 100) / 100;

  const courses = rows.map((r) => {
    const mine = refunds.filter((f) => f.ledger_id === r.id);
    const refunded = money(mine.filter((f) => live(f.status)).reduce((s, f) => s + Number(f.amount), 0));
    const gross = Number(r.gross_amount);
    return {
      ledger_id: r.id, subject_id: r.subject_id,
      subject_name: subjectName.get(r.subject_id) ?? '—',
      student_name: userName.get(r.student_id) ?? '—',
      teacher_name: userName.get(r.teacher_id) ?? '—',
      price: gross, teacher_share: Number(r.teacher_share), platform_share: Number(r.platform_share), gateway_fee: Number(r.gateway_fee),
      status: r.status, created_at: r.created_at, currency: r.currency,
      refunded_amount: refunded, refundable: (r.status === 'paid' || r.status === 'settled') && money(gross - refunded) > 0,
      refunds: mine.map((f) => ({ amount: Number(f.amount), mode: f.mode, status: f.status, created_at: f.created_at })),
    };
  });
  const paidTotal = money(all.reduce((s, r) => s + Number(r.gross_amount), 0));
  const refundedTotal = money(refunds.filter((f) => live(f.status)).reduce((s, f) => s + Number(f.amount), 0));
  const first = rows[0];
  const firstTxnRef = gatewayTransactionRefFromReference(
    first.gateway_id ? (gatewayProvider.get(first.gateway_id) ?? null) : null,
    first.provider_payment_id,
  );
  // The gateway's own order id, when the ledger has it. It is what the gateway's dashboard
  // searches by, so it is shown next to our internal order id rather than instead of it.
  const gatewayOrderId = all.map((r) => r.gateway_order_id).find((v) => !!v) ?? null;
  return NextResponse.json({
    success: true,
    gateway_txn_id: firstTxnRef,
    gateway_order_id: gatewayOrderId,
    internal_order_id: first.order_id ?? null,
    created_at: first.created_at,
    currency: first.currency,
    student_name: courses[0].student_name,
    manual: !first.gateway_id || !firstTxnRef,
    // purchase totals (whole purchase) and the viewer's own courses
    paid_total: paidTotal,
    refunded_total: refundedTotal,
    refundable_total: money(paidTotal - refundedTotal),
    courses,
    totals: {
      price: money(courses.reduce((s, c) => s + c.price, 0)),
      teacher_share: money(courses.reduce((s, c) => s + c.teacher_share, 0)),
      platform_share: money(courses.reduce((s, c) => s + c.platform_share, 0)),
      gateway_fee: money(courses.reduce((s, c) => s + c.gateway_fee, 0)),
    },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
