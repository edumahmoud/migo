import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireStudent, authErrorResponse } from '@/lib/auth-helpers';
import { getRefundRequestWindowHours } from '@/lib/finance/refund-window';
import { notifyUsers } from '@/lib/notifications-service';

/**
 * Student refund requests. A student can ASK for a refund; the money still
 * moves only through the admin/teacher refund flow.
 *
 * GET  → the student's own requests (newest first) + the current request window.
 * POST → { order_id, reason? } creates one request for one of their own paid
 *        purchases, inside the request window, if nothing is open or refunded.
 */

export async function GET(request: NextRequest) {
  const auth = await requireStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const [{ data, error }, windowHours] = await Promise.all([
    supabaseServer
      .from('refund_requests')
      .select('id, order_id, subject_id, status, reason, review_note, created_at, reviewed_at, execution_status, execution_error')
      .eq('student_id', auth.user.id)
      .order('created_at', { ascending: false })
      .limit(100),
    getRefundRequestWindowHours(),
  ]);

  if (error) {
    return NextResponse.json({ success: false, error: 'تعذر تحميل طلبات الاسترداد' }, { status: 500 });
  }

  const rows = (data ?? []) as Array<{ subject_id?: string | null }>;
  const subjectIds = [...new Set(rows.map((r) => r.subject_id).filter(Boolean))] as string[];
  const names = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data: subs } = await supabaseServer.from('subjects').select('id, name').in('id', subjectIds);
    for (const s of (subs ?? []) as Array<{ id: string; name: string }>) names.set(s.id, s.name);
  }

  return NextResponse.json({
    success: true,
    window_hours: windowHours,
    requests: rows.map((r) => ({
      ...r,
      subject_name: r.subject_id ? names.get(r.subject_id) ?? null : null,
    })),
  });
}

export async function POST(request: NextRequest) {
  const auth = await requireStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const orderId = String((body as { order_id?: unknown })?.order_id ?? '');
  const reasonRaw = (body as { reason?: unknown })?.reason;
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim().slice(0, 500) : null;
  if (!orderId) return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });

  // The purchase must be the student's own.
  const { data: orderRow } = await supabaseServer
    .from('orders')
    .select('id, student_id, subject_id, status, paid_at, activated_at, amount, currency')
    .eq('id', orderId)
    .maybeSingle();
  const order = orderRow as {
    id: string; student_id: string; subject_id: string; status: string;
    paid_at: string | null; activated_at: string | null; amount: number; currency: string;
  } | null;
  if (!order || order.student_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'لا يمكنك طلب استرداد لعملية غير تابعة لك' }, { status: 403 });
  }
  if (order.status !== 'paid' && order.status !== 'settled') {
    return NextResponse.json({ success: false, error: 'هذه العملية غير مدفوعة' }, { status: 400 });
  }

  const { data: ledgerRow } = await supabaseServer
    .from('financial_ledger')
    .select('id, teacher_id, status, created_at')
    .eq('order_id', orderId)
    .maybeSingle();
  const ledger = ledgerRow as { id: string; teacher_id: string | null; status: string; created_at: string } | null;

  // Already refunded? Then there is nothing left to ask for.
  if (ledger && ['refunded', 'refund_pending'].includes(ledger.status)) {
    return NextResponse.json({ success: false, error: 'تم استرداد هذه العملية بالفعل' }, { status: 409 });
  }
  const { data: existingRefund } = await supabaseServer
    .from('refunds')
    .select('id')
    .eq('order_id', orderId)
    .limit(1)
    .maybeSingle();
  if (existingRefund) {
    return NextResponse.json({ success: false, error: 'تم استرداد هذه العملية بالفعل' }, { status: 409 });
  }

  // Request window, counted from activation (fallback: payment time).
  const windowHours = await getRefundRequestWindowHours();
  const anchorIso = order.activated_at || order.paid_at || ledger?.created_at || null;
  if (anchorIso) {
    const elapsedHours = (Date.now() - new Date(anchorIso).getTime()) / 3600_000;
    if (elapsedHours > windowHours) {
      return NextResponse.json(
        { success: false, error: `انتهت مدة السماح بطلب الاسترداد (${windowHours} ساعة)` },
        { status: 400 },
      );
    }
  }

  const { data: inserted, error: insertError } = await supabaseServer
    .from('refund_requests')
    .insert({
      order_id: orderId,
      student_id: auth.user.id,
      subject_id: order.subject_id,
      teacher_id: ledger?.teacher_id ?? null,
      ledger_id: ledger?.id ?? null,
      reason,
      status: 'pending',
    })
    .select('id, order_id, status, created_at')
    .single();

  if (insertError) {
    // 23505 = the partial unique index: one open request per purchase.
    if (insertError.code === '23505') {
      return NextResponse.json({ success: false, error: 'لديك طلب استرداد مفتوح لهذه العملية' }, { status: 409 });
    }
    return NextResponse.json({ success: false, error: 'تعذر إرسال الطلب' }, { status: 500 });
  }

  // Notify the teacher of the course and every admin.
  try {
    const { data: studentRow } = await supabaseServer.from('users').select('name').eq('id', auth.user.id).maybeSingle();
    const studentName = (studentRow as { name?: string } | null)?.name ?? 'طالب';
    const { data: subj } = await supabaseServer.from('subjects').select('name, join_code').eq('id', order.subject_id).maybeSingle();
    const subjectName = (subj as { name?: string } | null)?.name ?? 'مقرر';
    const subjectCode = (((subj as { join_code?: string | null } | null)?.join_code) ?? '').trim();
    const { data: paidPayment } = await supabaseServer
      .from('payments')
      .select('provider_payment_id')
      .eq('order_id', orderId)
      .eq('status', 'paid')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const rawTx = ((paidPayment as { provider_payment_id?: string | null } | null)?.provider_payment_id ?? '').trim();
    const txHead = rawTx.split(':')[0];
    const txCode = /^[0-9]{5,}$/.test(txHead) ? txHead : rawTx || null;
    const { data: admins } = await supabaseServer.from('users').select('id').in('role', ['admin', 'superadmin']);
    const adminIds = ((admins ?? []) as Array<{ id: string }>).map((a) => a.id);
    const message = [
      `${studentName} طلب استرداد قيمة «${subjectName}»${subjectCode ? ` (كود: ${subjectCode})` : ''} بمبلغ ${Number(order.amount).toFixed(2)} ${order.currency}.`,
      `رقم عملية البوابة: ${txCode ?? 'لا يوجد (دفع نقدي أو تفعيل يدوي)'}`,
      ...(reason ? [`سبب الطالب: ${reason}`] : []),
    ].join('\n');
    if (ledger?.teacher_id) await notifyUsers([ledger.teacher_id], 'refund_request', 'طلب استرداد جديد', message, '/dashboard');
    if (adminIds.length > 0) await notifyUsers(adminIds, 'refund_request', 'طلب استرداد جديد', message, '/dashboard');
  } catch {
    // A failed notification must not lose the request.
  }

  return NextResponse.json({ success: true, request: inserted });
}
