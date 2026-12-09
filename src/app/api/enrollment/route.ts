import { NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import { notifyUser, notifyUsers } from '@/lib/notifications-service';
import { effectiveJoinPrice } from '@/lib/enrollment/join-by-code';
import { decideTeacherAddStatus, TEACHER_ADD_METHOD, TEACHER_ADD_PENDING_NOTE, teacherAddApprovalExpiry } from '@/lib/enrollment/teacher-add';
import { grantExpiryFor, parseGrantDuration } from '@/lib/enrollment/grant-lifecycle';

/**
 * POST /api/enrollment
 * Manage subject enrollment requests (approve, reject, approveAll, rejectAll, add, remove).
 * Uses service role to bypass RLS issues.
 *
 * Body: {
 *   action: 'approve' | 'reject' | 'approveAll' | 'rejectAll' | 'add' | 'remove',
 *   subjectId: string,
 *   studentId?: string,       // required for approve, reject, add, remove
 * }
 */
/**
 * A teacher-added row on a paid course waits for an administrator. The period
 * the teacher chose was measured from the request; once approved it is
 * re-measured from the approval instant, so waiting three days for the review
 * does not eat three days of the student's access.
 */
async function remeasureTeacherAddExpiry(subjectId: string, studentIds: string[]) {
  if (studentIds.length === 0) return;
  const approvedAt = new Date();
  const { data } = await supabaseServer
    .from('subject_students')
    .select('id, enrolled_at, grant_expires_at')
    .eq('subject_id', subjectId)
    .eq('enrollment_method', TEACHER_ADD_METHOD)
    .eq('status', 'approved')
    .in('student_id', studentIds);
  const rows = (data ?? []) as Array<{ id: string; enrolled_at: string | null; grant_expires_at: string | null }>;
  await Promise.all(
    rows.map(async (row) => {
      const expiresAt = teacherAddApprovalExpiry(row, approvedAt);
      const { error } = await supabaseServer
        .from('subject_students')
        .update({
          grant_expires_at: expiresAt,
          enrolled_at: approvedAt.toISOString(),
          current_period_end: expiresAt,
          next_billing_at: expiresAt,
        })
        .eq('id', row.id);
      if (error) console.error('[enrollment] expiry re-measure failed:', error.message);
    }),
  );
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { action, subjectId, studentId } = body;

    if (!action || !['approve', 'reject', 'approveAll', 'rejectAll', 'add', 'remove'].includes(action)) {
      return NextResponse.json({ error: 'إجراء غير صالح' }, { status: 400 });
    }

    if (!subjectId) {
      return NextResponse.json({ error: 'معرف المقرر مطلوب' }, { status: 400 });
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
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 });
    }

    // Get teacher profile (with name for notification messages)
    const { data: profile, error: profileError } = await supabaseServer
      .from('users')
      .select('id, role, name')
      .eq('id', authUser.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json({ error: 'لم يتم العثور على الملف الشخصي' }, { status: 404 });
    }

    if (profile.role !== 'teacher') {
      return NextResponse.json({ error: 'هذه الميزة متاحة للمعلمين فقط' }, { status: 403 });
    }

    // Verify the teacher owns this subject and get subject name + price
    const { data: subject, error: subjectError } = await supabaseServer
      .from('subjects')
      .select('id, teacher_id, name, price')
      .eq('id', subjectId)
      .single();

    if (subjectError || !subject) {
      return NextResponse.json({ error: 'المقرر غير موجود' }, { status: 404 });
    }

    if (subject.teacher_id !== profile.id) {
      // Also check if the teacher is a co-teacher in subject_teachers
      const { data: coTeacherEntry } = await supabaseServer
        .from('subject_teachers')
        .select('id')
        .eq('subject_id', subjectId)
        .eq('teacher_id', profile.id)
        .maybeSingle();

      if (!coTeacherEntry) {
        return NextResponse.json({ error: 'ليس لديك صلاحية على هذا المقرر' }, { status: 403 });
      }
    }

    const subjectName = subject.name;
    const teacherName = profile.name || 'المعلم';

    // 2. Perform the requested action
    if (action === 'approve') {
      if (!studentId) {
        return NextResponse.json({ error: 'معرف الطالب مطلوب' }, { status: 400 });
      }

      const { error } = await supabaseServer
        .from('subject_students')
        .update({
          status: 'approved',
          current_period_start: new Date().toISOString(),
          current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          next_billing_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          monthly_price: subject.price ?? 0,
        })
        .eq('subject_id', subjectId)
        .eq('student_id', studentId)
        .eq('status', 'pending');

      if (error) {
        console.error('[enrollment] Error approving:', error);
        return NextResponse.json({ error: 'حدث خطأ أثناء قبول الطلب' }, { status: 500 });
      }

      await remeasureTeacherAddExpiry(subjectId, [studentId]);

      // Notify the student their request was approved
      await notifyUser(
        studentId,
        'enrollment',
        'تم قبول طلب الانضمام',
        `تم قبول طلب انضمامك إلى مقرر "${subjectName}" بواسطة ${teacherName}`,
        `subject:${subjectId}:students`
      );

      return NextResponse.json({ success: true, message: 'تم قبول الطالب بنجاح' });

    } else if (action === 'reject') {
      if (!studentId) {
        return NextResponse.json({ error: 'معرف الطالب مطلوب' }, { status: 400 });
      }

      const { error } = await supabaseServer
        .from('subject_students')
        .update({ status: 'rejected' })
        .eq('subject_id', subjectId)
        .eq('student_id', studentId)
        .eq('status', 'pending');

      if (error) {
        console.error('[enrollment] Error rejecting:', error);
        return NextResponse.json({ error: 'حدث خطأ أثناء رفض الطلب' }, { status: 500 });
      }

      // Notify the student their request was rejected
      await notifyUser(
        studentId,
        'enrollment',
        'تم رفض طلب الانضمام',
        `تم رفض طلب انضمامك إلى مقرر "${subjectName}" بواسطة ${teacherName}`,
        `subject:${subjectId}:students`
      );

      return NextResponse.json({ success: true, message: 'تم رفض الطلب' });

    } else if (action === 'approveAll') {
      // Get pending students list first
      const { data: pendingList } = await supabaseServer
        .from('subject_students')
        .select('student_id')
        .eq('subject_id', subjectId)
        .eq('status', 'pending');

      const count = pendingList?.length || 0;

      if (count === 0) {
        return NextResponse.json({ success: true, message: 'لا توجد طلبات معلقة', count: 0 });
      }

      const { error } = await supabaseServer
        .from('subject_students')
        .update({
          status: 'approved',
          current_period_start: new Date().toISOString(),
          current_period_end: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          next_billing_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
          monthly_price: subject.price ?? 0,
        })
        .eq('subject_id', subjectId)
        .eq('status', 'pending');

      if (error) {
        console.error('[enrollment] Error approving all:', error);
        return NextResponse.json({ error: 'حدث خطأ أثناء قبول جميع الطلبات' }, { status: 500 });
      }

      // Notify all approved students
      const studentIds = pendingList!.map((s: { student_id: string }) => s.student_id);
      await remeasureTeacherAddExpiry(subjectId, studentIds);
      await notifyUsers(
        studentIds,
        'enrollment',
        'تم قبول طلب الانضمام',
        `تم قبول طلب انضمامك إلى مقرر "${subjectName}" بواسطة ${teacherName}`,
        `subject:${subjectId}:students`
      );

      return NextResponse.json({
        success: true,
        message: `تم قبول ${count} طلب بنجاح`,
        count,
      });

    } else if (action === 'rejectAll') {
      // Get pending students list first
      const { data: pendingList } = await supabaseServer
        .from('subject_students')
        .select('student_id')
        .eq('subject_id', subjectId)
        .eq('status', 'pending');

      const count = pendingList?.length || 0;

      if (count === 0) {
        return NextResponse.json({ success: true, message: 'لا توجد طلبات معلقة', count: 0 });
      }

      const { error } = await supabaseServer
        .from('subject_students')
        .update({ status: 'rejected' })
        .eq('subject_id', subjectId)
        .eq('status', 'pending');

      if (error) {
        console.error('[enrollment] Error rejecting all:', error);
        return NextResponse.json({ error: 'حدث خطأ أثناء رفض جميع الطلبات' }, { status: 500 });
      }

      // Notify all rejected students
      const studentIds = pendingList!.map((s: { student_id: string }) => s.student_id);
      await notifyUsers(
        studentIds,
        'enrollment',
        'تم رفض طلب الانضمام',
        `تم رفض طلب انضمامك إلى مقرر "${subjectName}" بواسطة ${teacherName}`,
        `subject:${subjectId}:students`
      );

      return NextResponse.json({
        success: true,
        message: `تم رفض ${count} طلب`,
        count,
      });

    } else if (action === 'add') {
      if (!studentId) {
        return NextResponse.json({ error: 'معرف الطالب مطلوب' }, { status: 400 });
      }

      // v257: a hand-added enrolment is only immediate for a free course. A
      // paid course needs an administrator to approve it, because this path
      // creates access with no order and no payment behind it.
      const { data: addPlanRows } = await supabaseServer
        .from('subject_subscription_plans')
        .select('price, is_active')
        .eq('subject_id', subjectId)
        .eq('is_active', true);
      const addPrice = effectiveJoinPrice({
        subjectPrice: (subject as { price?: number | null }).price,
        plans: addPlanRows as Array<{ price?: number | null; is_active?: boolean | null }> | null,
      });
      const addStatus = decideTeacherAddStatus(addPrice);
      // The teacher picks the period in the add form. A free course starts now;
      // a paid course carries the requested end until an admin approves, and
      // the approval re-measures the same period from its own instant.
      const addDuration = parseGrantDuration((body as { duration?: unknown })?.duration);
      const addStartedAt = new Date();
      const addExpiresAt = grantExpiryFor(addStartedAt, addDuration);

      // Use upsert to handle existing records
      const { error } = await supabaseServer
        .from('subject_students')
        .upsert({
          subject_id: subjectId,
          student_id: studentId,
          status: addStatus,
          enrollment_method: TEACHER_ADD_METHOD,
          current_period_start: addStartedAt.toISOString(),
          current_period_end: addExpiresAt,
          // subject_students_period_required_check refuses an approved row that
          // has a period but no next_billing_at, so the seat's own end is
          // mirrored here. Nothing bills it: a hand-added seat has no order and
          // monthly_price 0, and the expiry cron closes it by grant_expires_at.
          next_billing_at: addExpiresAt,
          monthly_price: subject.price ?? 0,
          enrolled_at: addStartedAt.toISOString(),
          enrolled_by: profile.id,
          grant_expires_at: addExpiresAt,
        }, { onConflict: 'subject_id,student_id' });

      if (error) {
        console.error('[enrollment] Error adding student:', error);
        return NextResponse.json({ error: 'حدث خطأ أثناء إضافة الطالب' }, { status: 500 });
      }

      // Notify the student they were added to the course
      await notifyUser(
        studentId,
        'enrollment',
        addStatus === 'pending' ? 'طلب اشتراك في انتظار الموافقة' : 'تم إضافتك إلى مقرر',
        addStatus === 'pending'
          ? `أضافك ${teacherName} إلى مقرر "${subjectName}". ${TEACHER_ADD_PENDING_NOTE}`
          : `تم إضافتك إلى مقرر "${subjectName}" بواسطة ${teacherName}`,
        `subject:${subjectId}:students`
      );

      // A paid course waits for an administrator, so tell them it is waiting.
      if (addStatus === 'pending') {
        try {
          const { data: adminRows } = await supabaseServer
            .from('users')
            .select('id')
            .in('role', ['admin', 'superadmin']);
          const adminIds = ((adminRows ?? []) as Array<{ id: string }>).map((r) => r.id);
          if (adminIds.length > 0) {
            await notifyUsers(
              adminIds,
              'enrollment',
              'اشتراك مدفوع في انتظار موافقة',
              `أضاف المعلم ${teacherName} طالبًا إلى مقرر مدفوع "${subjectName}" بدون دفع — الاشتراك محتاج موافقة الإدارة.`,
              'admin:enrollments',
            );
          }
        } catch (adminNotifyErr) {
          console.error('[enrollment] admin notification failed:', adminNotifyErr);
        }
      }

      return NextResponse.json({
        success: true,
        status: addStatus,
        message: addStatus === 'pending'
          ? 'تمت إضافة الطالب، والاشتراك في انتظار موافقة الإدارة'
          : 'تم إضافة الطالب بنجاح',
      });

    } else if (action === 'remove') {
      if (!studentId) {
        return NextResponse.json({ error: 'معرف الطالب مطلوب' }, { status: 400 });
      }

      const { error } = await supabaseServer
        .from('subject_students')
        .delete()
        .eq('subject_id', subjectId)
        .eq('student_id', studentId);

      if (error) {
        console.error('[enrollment] Error removing student:', error);
        return NextResponse.json({ error: 'حدث خطأ أثناء إزالة الطالب' }, { status: 500 });
      }

      // Notify the student they were removed from the course
      await notifyUser(
        studentId,
        'enrollment',
        'تم إزالتك من المقرر',
        `تم إزالتك من مقرر "${subjectName}" بواسطة ${teacherName}`,
        `subject:${subjectId}:students`
      );

      return NextResponse.json({ success: true, message: 'تم إزالة الطالب من المقرر' });
    }

    return NextResponse.json({ error: 'إجراء غير معروف' }, { status: 400 });
  } catch (err) {
    console.error('[enrollment] Unexpected error:', err);
    return NextResponse.json({ error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
