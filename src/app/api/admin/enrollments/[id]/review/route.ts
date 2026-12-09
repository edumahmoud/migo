import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser } from '@/lib/notifications-service';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/enrollments/[id]/review
 *
 * approve / reject a `pending` enrolment. This exists for one reason: a
 * teacher can add a student to a PAID course by hand, with no order and no
 * payment behind it. That enrolment now lands as `pending`, and only an
 * administrator can open it. A free course never reaches this endpoint — it is
 * approved at creation.
 *
 * Body: { action: 'approve' | 'reject', note?: string }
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
  if (action !== 'approve' && action !== 'reject') {
    return NextResponse.json({ success: false, error: 'إجراء غير معروف' }, { status: 400 });
  }

  const { data: rowData } = await supabaseServer
    .from('subject_students')
    .select('id, subject_id, student_id, status, enrollment_method')
    .eq('id', id)
    .maybeSingle();

  const row = rowData as unknown as {
    id: string; subject_id: string; student_id: string; status: string; enrollment_method: string | null;
  } | null;

  if (!row) return NextResponse.json({ success: false, error: 'الاشتراك غير موجود' }, { status: 404 });
  if (row.status !== 'pending') {
    return NextResponse.json({ success: false, error: 'تمت مراجعة هذا الاشتراك بالفعل' }, { status: 409 });
  }

  const { data: subject } = await supabaseServer
    .from('subjects')
    .select('name, teacher_id')
    .eq('id', row.subject_id)
    .maybeSingle();
  const subjectRow = subject as { name?: string; teacher_id?: string | null } | null;
  const subjectName = subjectRow?.name ?? 'المقرر';

  const now = new Date().toISOString();
  const { error } = await supabaseServer
    .from('subject_students')
    .update(
      action === 'approve'
        ? { status: 'approved', enrolled_at: now }
        : { status: 'rejected' },
    )
    .eq('id', row.id)
    .eq('status', 'pending');

  if (error) {
    console.error('[admin/enrollments/review] update failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر تحديث الاشتراك' }, { status: 500 });
  }

  await notifyUser(
    row.student_id,
    'enrollment',
    action === 'approve' ? 'تم تفعيل اشتراكك' : 'تم رفض طلب الاشتراك',
    action === 'approve'
      ? `وافقت الإدارة على اشتراكك في مقرر "${subjectName}". يمكنك الدخول الآن.`
      : `رفضت الإدارة اشتراكك في مقرر "${subjectName}".`,
    `subject:${row.subject_id}:students`,
  );

  // The teacher asked for this seat: tell them what the administrator decided.
  const { data: studentRow } = await supabaseServer
    .from('users')
    .select('name, student_code')
    .eq('id', row.student_id)
    .maybeSingle();
  const studentRowTyped = studentRow as { name?: string | null; student_code?: string | null } | null;
  const studentName = studentRowTyped?.name ?? studentRowTyped?.student_code ?? null;
  const teacherId = subjectRow?.teacher_id ?? null;
  if (teacherId) {
    try {
      await notifyUser(
        teacherId,
        'enrollment',
        action === 'approve' ? 'تمت الموافقة على طلب المنحة' : 'تم رفض طلب المنحة',
        action === 'approve'
          ? `وافقت الإدارة على منح ${studentName ?? 'الطالب'} مقرر "${subjectName}".`
          : `رفضت الإدارة منح ${studentName ?? 'الطالب'} مقرر "${subjectName}".`,
        `subject:${row.subject_id}:students`,
      );
    } catch (notifyError) {
      console.error('[admin/enrollments/review] teacher notification failed:', notifyError);
    }
  }

  return NextResponse.json({ success: true, status: action === 'approve' ? 'approved' : 'rejected' });
}
