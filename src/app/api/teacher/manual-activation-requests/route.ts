import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';

/**
 * /api/teacher/manual-activation-requests
 *
 * A teacher no longer activates a pending order by themselves. They file a
 * request here (order + reason) and an admin approves or rejects it from
 * «الخدمات المدفوعة ← التفعيل اليدوي».
 *
 * GET  — the requests this teacher filed, newest first.
 * POST — file a request for one of their own pending orders.
 */

const BodySchema = z.object({
  orderId: z.string().uuid(),
  reason: z.string().trim().min(5).max(500),
});

export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('manual_activation_requests')
    .select('id, order_id, subject_id, reason, status, review_note, reviewed_at, created_at')
    .eq('teacher_id', auth.user.id)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error) return NextResponse.json({ success: false, error: 'تعذّر تحميل الطلبات' }, { status: 500 });
  return NextResponse.json({ success: true, requests: data ?? [] });
}

export async function POST(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'رقم الطلب مطلوب، والسبب ٥ أحرف على الأقل' },
      { status: 400 },
    );
  }

  const { orderId, reason } = parsed.data;
  const teacherId = auth.user.id;

  const { data: orderData, error: orderErr } = await supabaseServer
    .from('orders')
    .select('id, student_id, subject_id, status, subjects:subject_id (teacher_id)')
    .eq('id', orderId)
    .maybeSingle();

  const order = orderData as unknown as {
    id: string; student_id: string; subject_id: string; status: string;
    subjects: { teacher_id: string } | null;
  } | null;

  if (orderErr || !order) {
    return NextResponse.json({ success: false, error: 'الطلب غير موجود' }, { status: 404 });
  }
  if (order.subjects?.teacher_id !== teacherId) {
    return NextResponse.json({ success: false, error: 'غير مصرح — هذا المقرر لا ينتمي إليك' }, { status: 403 });
  }
  if (order.status !== 'pending') {
    return NextResponse.json(
      { success: false, error: `حالة الطلب: ${order.status} — يمكن طلب التفعيل للطلبات المعلّقة فقط` },
      { status: 400 },
    );
  }

  const { data: existing } = await supabaseServer
    .from('manual_activation_requests')
    .select('id')
    .eq('order_id', orderId)
    .eq('status', 'pending')
    .maybeSingle();

  if (existing) {
    return NextResponse.json({ success: false, error: 'يوجد طلب قيد المراجعة لنفس الطلب' }, { status: 409 });
  }

  const { data: created, error: insertErr } = await supabaseServer
    .from('manual_activation_requests')
    .insert({
      order_id: orderId,
      student_id: order.student_id,
      subject_id: order.subject_id,
      teacher_id: teacherId,
      reason,
      status: 'pending',
    })
    .select('id, status, created_at')
    .single();

  if (insertErr) {
    // The partial unique index is the last word on a double submit.
    if (insertErr.code === '23505') {
      return NextResponse.json({ success: false, error: 'يوجد طلب قيد المراجعة لنفس الطلب' }, { status: 409 });
    }
    console.error('[manual-activation] insert failed', insertErr.message);
    return NextResponse.json({ success: false, error: 'تعذّر إرسال الطلب' }, { status: 500 });
  }

  return NextResponse.json({ success: true, request: created, message: 'تم إرسال الطلب إلى الإدارة' });
}
