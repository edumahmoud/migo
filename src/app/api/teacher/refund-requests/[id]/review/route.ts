import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser } from '@/lib/notifications-service';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/teacher/refund-requests/[id]/review — the teacher decides on a
 * request for one of THEIR courses. Ownership is checked server-side. As with
 * the admin path, approving does not move money: it closes the request and
 * tells the student, and the refund itself runs from the ledger row.
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const action = String((body as { action?: unknown })?.action ?? '');
  const noteRaw = (body as { note?: unknown })?.note;
  const note = typeof noteRaw === 'string' ? noteRaw.trim().slice(0, 500) : null;
  if (action !== 'approve' && action !== 'reject') {
    return NextResponse.json({ success: false, error: 'إجراء غير معروف' }, { status: 400 });
  }

  const { data: rowData } = await supabaseServer
    .from('refund_requests')
    .select('id, order_id, student_id, subject_id, status, teacher_id')
    .eq('id', id)
    .maybeSingle();
  const row = rowData as { id: string; order_id: string; student_id: string; subject_id: string | null; status: string; teacher_id: string | null } | null;
  if (!row) return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  if (row.teacher_id !== auth.user.id) {
    return NextResponse.json({ success: false, error: 'هذا الطلب ليس لمقرراتك' }, { status: 403 });
  }
  if (row.status !== 'pending') {
    return NextResponse.json({ success: false, error: 'تمت مراجعة هذا الطلب بالفعل' }, { status: 409 });
  }

  const status = action === 'approve' ? 'approved' : 'rejected';
  const { error } = await supabaseServer
    .from('refund_requests')
    .update({
      status,
      reviewed_by: auth.user.id,
      reviewed_at: new Date().toISOString(),
      review_note: note,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'pending');

  if (error) return NextResponse.json({ success: false, error: 'تعذر حفظ القرار' }, { status: 500 });

  try {
    const { data: subj } = row.subject_id
      ? await supabaseServer.from('subjects').select('name, join_code').eq('id', row.subject_id).maybeSingle()
      : { data: null };
    const subjectName = (subj as { name?: string } | null)?.name ?? 'المقرر';
    const subjectCode = (((subj as { join_code?: string | null } | null)?.join_code) ?? '').trim();
    const subjectRef = subjectCode ? `«${subjectName}» (كود: ${subjectCode})` : `«${subjectName}»`;
    const { data: orderRow } = await supabaseServer
      .from('orders')
      .select('amount, currency')
      .eq('id', row.order_id)
      .maybeSingle();
    const orderAmount = (orderRow as { amount?: number | string | null; currency?: string | null } | null);
    const amountLine = orderAmount?.amount != null
      ? ` المبلغ: ${Number(orderAmount.amount).toFixed(2)} ${orderAmount.currency ?? 'EGP'}.`
      : '';
    const title = status === 'approved' ? 'تمت الموافقة على طلب الاسترداد' : 'تم رفض طلب الاسترداد';
    const message = status === 'approved'
      ? `وافق معلم ${subjectRef} على طلب الاسترداد.${amountLine} سيتم تنفيذ الاسترداد من الإدارة.`
      : `تم رفض طلب استرداد قيمة ${subjectRef}.${amountLine}${note ? ` السبب: ${note}` : ''}`;
    await notifyUser(row.student_id, 'refund_request_result', title, message, '/dashboard');
  } catch {
    // The decision is saved; a failed notification must not undo it.
  }

  return NextResponse.json({ success: true, status });
}
