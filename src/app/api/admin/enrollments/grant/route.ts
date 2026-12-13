import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { notifyUser } from '@/lib/notifications-service';
import { ADMIN_GRANT_METHOD, ADMIN_GRANT_NOTE, ADMIN_GRANT_ROW, normalizeCode } from '@/lib/enrollment/admin-grant';
import { classifyExistingEnrollment, grantExpiryFor, parseGrantDuration } from '@/lib/enrollment/grant-lifecycle';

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
    // A seat this student already holds decides whether a grant may land at all,
    // so the form can mark it before the administrator presses anything.
    type Seat = { status: string | null; enrollment_method: string | null; grant_expires_at: string | null };
    let seat: Seat | null = null;
    if (courseCode) {
      const { data: subjectRow } = await supabaseServer
        .from('subjects')
        .select('id')
        .eq('join_code', courseCode)
        .maybeSingle();
      const subjectId = (subjectRow as { id: string } | null)?.id;
      if (subjectId) {
        const { data: current } = await supabaseServer
          .from('subject_students')
          .select('status, enrollment_method, grant_expires_at')
          .eq('student_id', student.id)
          .eq('subject_id', subjectId)
          .maybeSingle();
        seat = (current as Seat | null) ?? null;
      }
    }
    return NextResponse.json({
      success: true,
      student: { id: student.id, name: student.name, email: student.email, student_code: student.student_code, account_status: student.account_status },
      enrollment: seat
        ? { status: seat.status, method: seat.enrollment_method, grant_expires_at: seat.grant_expires_at }
        : null,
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

  const rawCodes = (body as { studentCodes?: unknown })?.studentCodes;
  const singleCode = normalizeCode((body as { studentCode?: unknown })?.studentCode);
  const codes = Array.from(
    new Set(
      (Array.isArray(rawCodes) ? rawCodes : singleCode ? [singleCode] : [])
        .map((value) => normalizeCode(value))
        .filter(Boolean),
    ),
  );
  const courseCode = normalizeCode((body as { courseCode?: unknown })?.courseCode);
  const duration = parseGrantDuration((body as { duration?: unknown })?.duration);
  if (codes.length === 0 || !courseCode) {
    return NextResponse.json({ success: false, error: 'كود الطالب وكود المقرر مطلوبان' }, { status: 400 });
  }
  // One request grants one course to a class-sized list; beyond that the admin
  // should be using a bulk import, not a pasted list.
  if (codes.length > 200) {
    return NextResponse.json({ success: false, error: 'الحد الأقصى ٢٠٠ طالب في المرة' }, { status: 400 });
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

  const grantedAt = new Date();
  const expiresAt = grantExpiryFor(grantedAt, duration);

  type Outcome =
    | { student_code: string; status: 'granted'; student_name: string | null; student_id: string; expires_at: string }
    | { student_code: string; status: 'not_found' | 'already' | 'ineligible' | 'failed'; student_name: string | null; student_id?: string; error?: string };

  const outcomes: Outcome[] = [];

  for (const studentCode of codes) {
    const { data: studentData } = await supabaseServer
      .from('users')
      .select('id, name, email, student_code')
      .eq('student_code', studentCode)
      .eq('role', 'student')
      .maybeSingle();
    const student = studentData as StudentRow | null;
    if (!student) {
      outcomes.push({ student_code: studentCode, status: 'not_found', student_name: null, error: 'لا يوجد طالب بهذا الكود' });
      continue;
    }

    // A seat this student already holds is theirs: a grant never overwrites a paid
    // enrolment, shortens it or relabels it. The administrator is told which case it is.
    const { data: existing } = await supabaseServer
      .from('subject_students')
      .select('id, status, enrollment_method')
      .eq('subject_id', subject.id)
      .eq('student_id', student.id)
      .maybeSingle();
    const current = existing as { id: string; status: string | null; enrollment_method: string | null } | null;
    const eligibility = classifyExistingEnrollment(current);
    if (eligibility !== 'eligible') {
      const status = eligibility === 'already_granted' ? 'already' : 'ineligible';
      const error = eligibility === 'already_granted' ? 'ممنوح بالفعل' : 'غير مؤهل — دافع بالفعل';
      if (codes.length === 1) {
        return NextResponse.json({ success: false, error, status }, { status: 409 });
      }
      outcomes.push({ student_code: studentCode, status, student_name: student.name, student_id: student.id, error });
      continue;
    }

    const { error: upsertError } = await supabaseServer
      .from('subject_students')
      .upsert({
        subject_id: subject.id,
        student_id: student.id,
        ...ADMIN_GRANT_ROW,
        current_period_start: grantedAt.toISOString(),
        enrolled_at: grantedAt.toISOString(),
        enrolled_by: auth.user.id,
        grant_expires_at: expiresAt,
      }, { onConflict: 'subject_id,student_id' });

    if (upsertError) {
      console.error('[admin/enrollments/grant] upsert failed:', upsertError.message);
      outcomes.push({ student_code: studentCode, status: 'failed', student_name: student.name, student_id: student.id, error: 'تعذّر إنشاء المنحة' });
      continue;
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
          granted_at: grantedAt.toISOString(),
          grant_expires_at: expiresAt,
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
        `${ADMIN_GRANT_NOTE} (${subject.name}) — الوصول متاح حتى ${expiresAt.slice(0, 10)}.`,
        `subject:${subject.id}`,
      );
    } catch {
      // Notification is best-effort; the enrolment is already in place.
    }

    outcomes.push({
      student_code: studentCode,
      status: 'granted',
      student_name: student.name,
      student_id: student.id,
      expires_at: expiresAt,
    });
  }

  const granted = outcomes.filter((o) => o.status === 'granted');

  // The teacher owns the course: a granted seat changes their roster, so they hear about it.
  const teacherId = subject.teacher_id ?? null;
  if (teacherId && granted.length > 0) {
    try {
      const names = granted.map((g) => g.student_name ?? g.student_code).slice(0, 5).join('، ');
      await notifyUser(
        teacherId,
        'enrollment',
        'منحة إدارية على مقررك',
        `منحت الإدارة ${granted.length} طالبًا مقرر "${subject.name}"${granted.length === 1 ? `: ${names}` : ` (${names}${granted.length > 5 ? '…' : ''})`} — وصولهم حتى ${expiresAt.slice(0, 10)}.`,
        `subject:${subject.id}:students`,
      );
    } catch (notifyError) {
      console.error('[admin/enrollments/grant] teacher notification failed:', notifyError);
    }
  }

  return NextResponse.json({
    success: true,
    grant_expires_at: expiresAt,
    results: outcomes,
    // Single-student callers keep the original shape.
    grant: granted.length === 1
      ? {
          student_id: granted[0].student_id,
          student_name: granted[0].student_name,
          subject_id: subject.id,
          subject_name: subject.name,
          method: ADMIN_GRANT_METHOD,
          expires_at: expiresAt,
        }
      : undefined,
  });
}
