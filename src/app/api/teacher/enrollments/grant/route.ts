import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { TEACHER_ADD_METHOD, defaultTeacherAddExpiry } from '@/lib/enrollment/teacher-add';
import { normalizeCode } from '@/lib/enrollment/admin-grant';
import { notifyAdmins } from '@/lib/notifications/notify-admins';

/**
 * POST /api/teacher/enrollments/grant  { studentCode, courseCode }
 *
 * A teacher hands one of their own students a seat on one of their own
 * courses, by student code and course code. This is the same hand-add path as
 * before (`teacher_add`), unified into the grant flow: it never charges and it
 * always waits for an administrator, because a seat handed over with no order
 * and no payment is the administrator's call.
 */
export async function POST(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }
  const studentCode = normalizeCode((body as { studentCode?: unknown })?.studentCode);
  const courseCode = normalizeCode((body as { courseCode?: unknown })?.courseCode);
  if (!studentCode || !courseCode) {
    return NextResponse.json({ success: false, error: 'كود الطالب وكود المقرر مطلوبان' }, { status: 400 });
  }

  const { data: subjectData } = await supabaseServer
    .from('subjects')
    .select('id, name, teacher_id')
    .eq('join_code', courseCode)
    .eq('teacher_id', auth.user.id)
    .maybeSingle();
  const subject = subjectData as { id: string; name: string; teacher_id: string } | null;
  if (!subject) {
    return NextResponse.json({ success: false, error: 'لا يوجد مقرر بهذا الكود ضمن مقرراتك' }, { status: 404 });
  }

  const { data: studentData } = await supabaseServer
    .from('users')
    .select('id, name, email, student_code')
    .eq('student_code', studentCode)
    .eq('role', 'student')
    .maybeSingle();
  const student = studentData as { id: string; name: string | null; email: string | null; student_code: string | null } | null;
  if (!student) {
    return NextResponse.json({ success: false, error: 'لا يوجد طالب بهذا الكود' }, { status: 404 });
  }

  const { data: existing } = await supabaseServer
    .from('subject_students')
    .select('id, status')
    .eq('subject_id', subject.id)
    .eq('student_id', student.id)
    .maybeSingle();
  if (existing) {
    return NextResponse.json({ success: false, error: 'الطالب مسجل بالفعل في هذا المقرر' }, { status: 409 });
  }

  // The seat waits for an administrator, and it already carries the end it will
  // have: a teacher-created grant never renders as permanent.
  const startedAt = new Date();
  const expiresAt = defaultTeacherAddExpiry(startedAt);
  const { error } = await supabaseServer.from('subject_students').insert({
    subject_id: subject.id,
    student_id: student.id,
    status: 'pending',
    enrollment_method: TEACHER_ADD_METHOD,
    current_period_start: startedAt.toISOString(),
    current_period_end: expiresAt,
    next_billing_at: expiresAt,
    monthly_price: 0,
    enrolled_at: startedAt.toISOString(),
    enrolled_by: auth.user.id,
    grant_expires_at: expiresAt,
  });

  if (error) {
    console.error('[teacher/enrollments/grant] insert failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر إنشاء المنحة' }, { status: 500 });
  }

  // The seat waits for an administrator, so the administrator has to hear about it.
  try {
    await notifyAdmins(
      'enrollment',
      'طلب منحة جديد بانتظار موافقتك',
      `${auth.user.email ?? 'مدرس'} أضاف ${student.name ?? student.student_code ?? 'طالب'} إلى مقرر "${subject.name}" بدون دفع.`,
      'admin:grants',
    );
  } catch (notifyError) {
    console.error('[teacher/enrollments/grant] admin notification failed:', notifyError);
  }

  return NextResponse.json({
    success: true,
    grant: { student_id: student.id, student_name: student.name, subject_id: subject.id, subject_name: subject.name, status: 'pending' },
  });
}
