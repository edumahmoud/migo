import { NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import { notifyUser, notifyUsers } from '@/lib/notifications-service';
import { effectiveJoinPrice } from '@/lib/enrollment/join-by-code';
import { decideTeacherAddStatus, defaultTeacherAddExpiry, TEACHER_ADD_METHOD, type TeacherAddStatus } from '@/lib/enrollment/teacher-add';

/**
 * v257: linking a teacher used to enrol the student in every one of that
 * teacher's courses with status 'approved', paid or not. A free course can
 * still open immediately; a paid one waits for an administrator.
 */
async function statusBySubject(subjects: Array<{ id: string; price: number | null }>): Promise<Map<string, TeacherAddStatus>> {
  const statuses = new Map<string, TeacherAddStatus>();
  if (subjects.length === 0) return statuses;
  const { data: planRows } = await supabaseServer
    .from('subject_subscription_plans')
    .select('subject_id, price, is_active')
    .in('subject_id', subjects.map((s) => s.id))
    .eq('is_active', true);
  const plansBySubject = new Map<string, Array<{ price?: number | null; is_active?: boolean | null }>>();
  for (const row of (planRows ?? []) as Array<{ subject_id: string; price: number | null; is_active: boolean }>) {
    const list = plansBySubject.get(row.subject_id) ?? [];
    list.push(row);
    plansBySubject.set(row.subject_id, list);
  }
  for (const subject of subjects) {
    const price = effectiveJoinPrice({ subjectPrice: subject.price, plans: plansBySubject.get(subject.id) ?? null });
    statuses.set(subject.id, decideTeacherAddStatus(price));
  }
  return statuses;
}

/**
 * POST /api/link-teacher-approve
 * Approve or reject a student's link request, or perform bulk operations.
 * Uses service role to bypass RLS issues.
 *
 * Body: { action: 'approve' | 'reject' | 'approveAll' | 'rejectAll', studentId?: string }
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action, studentId } = body;

    if (!action || !['approve', 'reject', 'approveAll', 'rejectAll'].includes(action)) {
      return NextResponse.json(
        { error: 'إجراء غير صالح' },
        { status: 400 }
      );
    }

    // 1. Verify the user is authenticated and is a teacher
    // Try Authorization header first, then fall back to cookie-based auth
    let authUser = null;
    const authHeader = request.headers.get('authorization');

    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      const { data: { user: headerUser }, error: headerError } = await supabaseServer.auth.getUser(token);
      if (!headerError && headerUser) {
        authUser = headerUser;
      }
    }

    if (!authUser) {
      const serverClient = await getSupabaseServerClient();
      const { data: { user: cookieUser }, error: cookieError } = await serverClient.auth.getUser();
      if (!cookieError && cookieUser) {
        authUser = cookieUser;
      }
    }

    if (!authUser) {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      );
    }

    // Get teacher profile
    const { data: profile, error: profileError } = await supabaseServer
      .from('users')
      .select('id, role')
      .eq('id', authUser.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'لم يتم العثور على الملف الشخصي' },
        { status: 404 }
      );
    }

    if (profile.role !== 'teacher') {
      return NextResponse.json(
        { error: 'هذه الميزة متاحة للمعلمين فقط' },
        { status: 403 }
      );
    }

    // 2. Perform the requested action
    if (action === 'approve') {
      if (!studentId) {
        return NextResponse.json(
          { error: 'معرف الطالب مطلوب' },
          { status: 400 }
        );
      }

      const { error } = await supabaseServer
        .from('teacher_student_links')
        .update({ status: 'approved' })
        .eq('teacher_id', profile.id)
        .eq('student_id', studentId)
        .eq('status', 'pending');

      if (error) {
        console.error('[link-teacher-approve] Error approving:', error);
        return NextResponse.json(
          { error: 'حدث خطأ أثناء قبول الطلب' },
          { status: 500 }
        );
      }

      // v104: Auto-enroll the student in ALL the teacher's subjects.
      // This is the missing piece — without it, the student is linked
      // to the teacher but has no subject_students rows, so they can't
      // see any course content (lessons/units return 403).
      try {
        const { data: teacherSubjects } = await supabaseServer
          .from('subjects')
          .select('id, price')
          .eq('teacher_id', profile.id);

        if (teacherSubjects && teacherSubjects.length > 0) {
          const subjectRows = teacherSubjects as Array<{ id: string; price: number | null }>;
          const statuses = await statusBySubject(subjectRows);
          const startedAt = new Date();
          const expiresAt = defaultTeacherAddExpiry(startedAt);
          const enrollmentsToInsert = subjectRows.map((s) => ({
            subject_id: s.id,
            student_id: studentId,
            status: statuses.get(s.id) ?? 'pending',
            enrollment_method: TEACHER_ADD_METHOD,
            enrolled_at: startedAt.toISOString(),
            // A teacher-created seat always ends; without this the student card
            // reads «دائم» and nothing ever closes it.
            grant_expires_at: expiresAt,
            current_period_start: startedAt.toISOString(),
            current_period_end: expiresAt,
            next_billing_at: expiresAt,
            monthly_price: s.price ?? 0,
          }));

          // ON CONFLICT DO NOTHING — idempotent
          await supabaseServer
            .from('subject_students')
            .upsert(enrollmentsToInsert, { onConflict: 'subject_id,student_id', ignoreDuplicates: true });

          console.info(`[link-teacher-approve] Auto-enrolled student ${studentId} in ${teacherSubjects.length} subjects`);
        }
      } catch (enrollErr) {
        // Non-fatal — the link is approved; enrollment can be backfilled
        // by the v104 migration later. Log and continue.
        console.error('[link-teacher-approve] Auto-enrollment error (non-fatal):', enrollErr);
      }

      // Send notification to the student about approval (DB + push)
      await notifyUser(
        studentId,
        'system',
        'تم قبول طلب الارتباط',
        `قبل المعلم طلب الارتباط بك. يمكنك الآن الوصول إلى مقرراته.`,
        'teachers',
      );

      return NextResponse.json({ success: true, message: 'تم قبول الطالب بنجاح' });

    } else if (action === 'reject') {
      if (!studentId) {
        return NextResponse.json(
          { error: 'معرف الطالب مطلوب' },
          { status: 400 }
        );
      }

      const { error } = await supabaseServer
        .from('teacher_student_links')
        .update({ status: 'rejected' })
        .eq('teacher_id', profile.id)
        .eq('student_id', studentId)
        .eq('status', 'pending');

      if (error) {
        console.error('[link-teacher-approve] Error rejecting:', error);
        return NextResponse.json(
          { error: 'حدث خطأ أثناء رفض الطلب' },
          { status: 500 }
        );
      }

      // Send notification to the student about rejection (DB + push)
      await notifyUser(
        studentId,
        'system',
        'تم رفض طلب الارتباط',
        `رفض المعلم طلب الارتباط بك.`,
        'teachers',
      );

      return NextResponse.json({ success: true, message: 'تم رفض الطلب' });

    } else if (action === 'approveAll') {
      // Get pending requests first
      const { data: pendingLinks } = await supabaseServer
        .from('teacher_student_links')
        .select('student_id')
        .eq('teacher_id', profile.id)
        .eq('status', 'pending');

      const count = pendingLinks?.length || 0;

      if (count === 0) {
        return NextResponse.json({ success: true, message: 'لا توجد طلبات معلقة', count: 0 });
      }

      const { error } = await supabaseServer
        .from('teacher_student_links')
        .update({ status: 'approved' })
        .eq('teacher_id', profile.id)
        .eq('status', 'pending');

      if (error) {
        console.error('[link-teacher-approve] Error approving all:', error);
        return NextResponse.json(
          { error: 'حدث خطأ أثناء قبول جميع الطلبات' },
          { status: 500 }
        );
      }

      // Send notifications to all approved students (DB + push)
      const approvedStudentIds = (pendingLinks || []).map((l: { student_id: string }) => l.student_id);
      await notifyUsers(
        approvedStudentIds,
        'system',
        'تم قبول طلب الارتباط',
        'قبل المعلم طلب الارتباط بك. يمكنك الآن الوصول إلى مقرراته.',
        'teachers',
      );

      // v104: Auto-enroll ALL approved students in ALL the teacher's subjects
      try {
        const { data: teacherSubjects } = await supabaseServer
          .from('subjects')
          .select('id, price')
          .eq('teacher_id', profile.id);

        if (teacherSubjects && teacherSubjects.length > 0 && approvedStudentIds.length > 0) {
          const subjectRows = teacherSubjects as Array<{ id: string; price: number | null }>;
          const statuses = await statusBySubject(subjectRows);
          const bulkStartedAt = new Date();
          const bulkExpiresAt = defaultTeacherAddExpiry(bulkStartedAt);
          const enrollmentsToInsert: Array<Record<string, unknown>> = [];
          for (const sid of approvedStudentIds) {
            for (const subj of subjectRows) {
              enrollmentsToInsert.push({
                subject_id: subj.id,
                student_id: sid,
                status: statuses.get(subj.id) ?? 'pending',
                enrollment_method: TEACHER_ADD_METHOD,
                enrolled_at: bulkStartedAt.toISOString(),
                grant_expires_at: bulkExpiresAt,
                current_period_start: bulkStartedAt.toISOString(),
                current_period_end: bulkExpiresAt,
                next_billing_at: bulkExpiresAt,
                monthly_price: subj.price ?? 0,
              });
            }
          }
          await supabaseServer
            .from('subject_students')
            .upsert(enrollmentsToInsert, { onConflict: 'subject_id,student_id', ignoreDuplicates: true });

          console.info(`[link-teacher-approve] Auto-enrolled ${approvedStudentIds.length} students in ${teacherSubjects.length} subjects`);
        }
      } catch (enrollErr) {
        console.error('[link-teacher-approve] Bulk auto-enrollment error (non-fatal):', enrollErr);
      }

      return NextResponse.json({
        success: true,
        message: `تم قبول ${count} طلب بنجاح`,
        count,
      });

    } else if (action === 'rejectAll') {
      // Get pending requests first (need student_ids for notifications)
      const { data: pendingLinks } = await supabaseServer
        .from('teacher_student_links')
        .select('student_id')
        .eq('teacher_id', profile.id)
        .eq('status', 'pending');

      const count = pendingLinks?.length || 0;

      const { error } = await supabaseServer
        .from('teacher_student_links')
        .update({ status: 'rejected' })
        .eq('teacher_id', profile.id)
        .eq('status', 'pending');

      if (error) {
        console.error('[link-teacher-approve] Error rejecting all:', error);
        return NextResponse.json(
          { error: 'حدث خطأ أثناء رفض جميع الطلبات' },
          { status: 500 }
        );
      }

      // Send notifications to all rejected students (DB + push)
      const rejectedStudentIds = (pendingLinks || []).map((l: { student_id: string }) => l.student_id);
      await notifyUsers(
        rejectedStudentIds,
        'system',
        'تم رفض طلب الارتباط',
        'رفض المعلم طلب الارتباط بك.',
        'teachers',
      );

      return NextResponse.json({
        success: true,
        message: `تم رفض ${count} طلب`,
        count,
      });
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 });
  } catch (err) {
    console.error('[link-teacher-approve] Unexpected error:', err);
    return NextResponse.json(
      { error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
