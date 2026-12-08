import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser } from '@/lib/notifications-service';
import { ADMIN_GRANT_METHOD, ADMIN_GRANT_NOTE, ADMIN_GRANT_ROW, normalizeCode } from '@/lib/enrollment/admin-grant';

/**
 * GET  /api/admin/enrollments/grant?student_code=...  → the student
 * GET  /api/admin/enrollments/grant?course_code=...   → the course
 * POST /api/admin/enrollments/grant  { studentCode, courseCode }
 *
 * An administrator hands a student a course with no payment. The enrolment is
 * approved immediately and recorded as `admin_grant`, with the admin, the time
 * and the course written to audit_events.
 */

type StudentRow = { id: string; name: string | null; email: string | null; student_code: string | null; account_status: string | null };
type SubjectRow = { id: string; name: string; price: number | null; currency: string | null; teacher_id: string | null };

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const studentCode = normalizeCode(request.nextUrl.searchParams.get('student_code'));
  const courseCode = normalizeCode(request.nextUrl.searchParams.get('course_code'));

  if (studentCode) {
    const { data } = await supabaseServer
      .from('users')
      .select('id, name, email, student_code, account_status')
      .eq('student_code', studentCode)
      .eq('role', 'student')
      .maybeSingle();
    const student = data as StudentRow | null;
    if (!student) {
      return NextResponse.json({ success: false, error: 'لا يوجد طالب بهذا الكود' }, { status: 404 });
    }
    return NextResponse.json({
      success: true,
      student: { id: student.id, name: student.name, email: student.email, student_code: student.student_code, account_status: student.account_status },
    });
  }

  if (courseCode) {
    const { data } = await supabaseServer
      .from('subjects')
      .select('id, name, price, currency, teacher_id')
      .eq('join_code', courseCode)
      .maybeSingle();
    const subject = data as SubjectRow | null;
    if (!subject) {
      return NextResponse.json({ success: false, error: 'لا يوجد مقرر بهذا الكود' }, { status: 404 });
    }
    let teacherName: string | null = null;
    if (subject.teacher_id) {
      const { data: teacher } = await supabaseServer
        .from('users')
        .select('name')
        .eq('id', subject.teacher_id)
        .maybeSingle();
      teacherName = (teacher as { name: string | null } | null)?.name ?? null;
    }
    return NextResponse.json({
      success: true,
      course: {
        id: subject.id,
        name: subject.name,
        price: Number(subject.price ?? 0),
        currency: subject.currency ?? 'EGP',
        teacher_name: teacherName,
      },
    });
  }

  return NextResponse.json({ success: false, error: 'أدخل كود الطالب أو كود المقرر' }, { status: 400 });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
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

  const { data: studentData } = await supabaseServer
    .from('users')
    .select('id, name, email, student_code')
    .eq('student_code', studentCode)
    .eq('role', 'student')
    .maybeSingle();
  const student = studentData as StudentRow | null;
  if (!student) {
    return NextResponse.json({ success: false, error: 'لا يوجد طالب بهذا الكود' }, { status: 404 });
  }

  const { data: subjectData } = await supabaseServer
    .from('subjects')
    .select('id, name, price, currency, teacher_id')
    .eq('join_code', courseCode)
    .maybeSingle();
  const subject = subjectData as SubjectRow | null;
  if (!subject) {
    return NextResponse.json({ success: false, error: 'لا يوجد مقرر بهذا الكود' }, { status: 404 });
  }

  const { data: existing } = await supabaseServer
    .from('subject_students')
    .select('id, status')
    .eq('subject_id', subject.id)
    .eq('student_id', student.id)
    .maybeSingle();
  const current = existing as { id: string; status: string } | null;
  if (current && current.status === 'approved') {
    return NextResponse.json({ success: false, error: 'الطالب مشترك بالفعل في هذا المقرر' }, { status: 409 });
  }

  const { error: upsertError } = await supabaseServer
    .from('subject_students')
    .upsert({
      subject_id: subject.id,
      student_id: student.id,
      ...ADMIN_GRANT_ROW,
      current_period_start: new Date().toISOString(),
      enrolled_at: new Date().toISOString(),
      enrolled_by: auth.user.id,
    }, { onConflict: 'subject_id,student_id' });

  if (upsertError) {
    console.error('[admin/enrollments/grant] upsert failed:', upsertError.message);
    return NextResponse.json({ success: false, error: 'تعذّر إنشاء المنحة' }, { status: 500 });
  }

  try {
    await supabaseServer.from('audit_events').insert({
      category: 'enrollment',
      action: 'admin_grant_enrollment',
      severity: 'notice',
      actor_id: auth.user.id,
      actor_email: auth.user.email ?? null,
      target_type: 'subject_student',
      target_id: `${subject.id}:${student.id}`,
      target_label: `${student.name ?? student.email ?? student.id} → ${subject.name}`,
      after_data: {
        method: ADMIN_GRANT_METHOD,
        subject_id: subject.id,
        subject_name: subject.name,
        student_id: student.id,
        student_code: student.student_code,
        course_code: courseCode,
        granted_at: new Date().toISOString(),
      },
      source: 'api',
    });
  } catch (auditError) {
    // The grant stands even if the audit write fails; log loudly instead.
    console.error('[admin/enrollments/grant] audit write failed:', auditError);
  }

  try {
    await notifyUser(
      student.id,
      'enrollment',
      'تم منحك مقررًا',
      `${ADMIN_GRANT_NOTE} (${subject.name})`,
      `subject:${subject.id}`,
    );
  } catch {
    // Notification is best-effort; the enrolment is already in place.
  }

  return NextResponse.json({
    success: true,
    grant: {
      student_id: student.id,
      student_name: student.name,
      subject_id: subject.id,
      subject_name: subject.name,
      method: ADMIN_GRANT_METHOD,
    },
  });
}
