import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser } from '@/lib/notifications-service';
// The approval is carried out by the existing manual-activation endpoint, so
// the order, the payment row, the enrollment and the financial ledger row are
// written by exactly the code that already handles manual activation.
import { POST as activateRoutePOST } from '@/app/api/teacher/subscriptions/activate/route';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/manual-activation-requests/[id]/review
 *
 * approve — runs the normal activation for the order (same RPC the gateway
 *           webhook uses, confirmed by this admin) and closes the request.
 * reject  — closes the request with the reason the admin typed; the order
 *           stays pending and the teacher sees why.
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const action = String((body as { action?: unknown })?.action ?? '');
  const noteRaw = (body as { note?: unknown })?.note;
  const note = typeof noteRaw === 'string' ? noteRaw.trim().slice(0, 500) : '';

  if (action !== 'approve' && action !== 'reject') {
    return NextResponse.json({ success: false, error: 'إجراء غير معروف' }, { status: 400 });
  }
  if (action === 'reject' && note.length < 3) {
    return NextResponse.json({ success: false, error: 'سبب الرفض مطلوب' }, { status: 400 });
  }

  const { data: rowData } = await supabaseServer
    .from('manual_activation_requests')
    .select('id, order_id, student_id, subject_id, teacher_id, reason, status')
    .eq('id', id)
    .maybeSingle();

  const row = rowData as unknown as {
    id: string; order_id: string; student_id: string; subject_id: string;
    teacher_id: string; reason: string; status: string;
  } | null;

  if (!row) return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  if (row.status !== 'pending') {
    return NextResponse.json({ success: false, error: 'تمت مراجعة هذا الطلب بالفعل' }, { status: 409 });
  }

  const now = new Date().toISOString();

  if (action === 'approve') {
    const innerUrl = new URL('/api/teacher/subscriptions/activate', request.nextUrl.origin);
    const innerRequest = new NextRequest(innerUrl, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify({ orderId: row.order_id }),
    });
    const innerResponse = await activateRoutePOST(innerRequest);
    const innerJson = (await innerResponse.json().catch(() => null)) as
      | { success?: boolean; error?: string; message?: string }
      | null;

    if (!innerJson?.success) {
      // The request stays pending: the admin can retry once the cause is fixed.
      const status = innerResponse.ok ? 400 : innerResponse.status;
      return NextResponse.json(
        { success: false, error: innerJson?.error || 'تعذّر التفعيل' },
        { status },
      );
    }

    const { error: updateErr } = await supabaseServer
      .from('manual_activation_requests')
      .update({ status: 'approved', reviewed_by: auth.user.id, reviewed_at: now, review_note: note || null })
      .eq('id', row.id)
      .eq('status', 'pending');

    if (updateErr) {
      console.error('[manual-activation] approved but request update failed', { id: row.id, error: updateErr.message });
      return NextResponse.json(
        { success: false, error: 'تم التفعيل لكن تعذّر تحديث الطلب — راجع الطلب يدويًا' },
        { status: 500 },
      );
    }

    await notifySafely(row, 'approved', note, now);
    return NextResponse.json({ success: true, status: 'approved', message: innerJson.message || 'تم تفعيل الاشتراك يدويًا' });
  }

  const { error: rejectErr } = await supabaseServer
    .from('manual_activation_requests')
    .update({ status: 'rejected', reviewed_by: auth.user.id, reviewed_at: now, review_note: note })
    .eq('id', row.id)
    .eq('status', 'pending');

  if (rejectErr) {
    console.error('[manual-activation] reject failed', { id: row.id, error: rejectErr.message });
    return NextResponse.json({ success: false, error: 'تعذّر حفظ القرار' }, { status: 500 });
  }

  await notifySafely(row, 'rejected', note, now);
  return NextResponse.json({ success: true, status: 'rejected', message: 'تم رفض الطلب' });
}

async function notifySafely(
  row: { student_id: string; teacher_id: string; subject_id: string; order_id: string },
  outcome: 'approved' | 'rejected',
  note: string,
  at: string,
): Promise<void> {
  try {
    const { data: subject } = await supabaseServer
      .from('subjects')
      .select('name, join_code')
      .eq('id', row.subject_id)
      .maybeSingle();
    const s = subject as { name?: string; join_code?: string | null } | null;
    const name = s?.name ?? 'المقرر';
    const code = (s?.join_code ?? '').trim();
    const subjectRef = code ? `«${name}» (كود: ${code})` : `«${name}»`;

    const title = outcome === 'approved' ? 'تمت الموافقة على طلب التفعيل اليدوي' : 'تم رفض طلب التفعيل اليدوي';
    const message = outcome === 'approved'
      ? `وافقت الإدارة على تفعيل ${subjectRef} يدويًا، وتم تفعيل اشتراك الطالب.`
      : `رُفض طلب تفعيل ${subjectRef} يدويًا.${note ? ` السبب: ${note}` : ''}`;

    await notifyUser(row.teacher_id, 'manual_activation_result', title, message, '/dashboard');
    if (outcome === 'approved') {
      await notifyUser(row.student_id, 'manual_activation_result', 'تم تفعيل اشتراكك', `تم تفعيل اشتراكك في ${subjectRef}.`, '/dashboard');
    }
  } catch (err) {
    // The decision is saved; a failed notification must not undo it.
    console.warn('[manual-activation] notification failed', { order: row.order_id, at, error: String(err) });
  }
}
