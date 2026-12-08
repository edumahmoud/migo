import { NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import { notifyUser, notifyUsers } from '@/lib/notifications-service';
import { decideJoinByCode, effectiveJoinPrice } from '@/lib/enrollment/join-by-code';

/**
 * POST /api/join-subject
 * Two modes:
 * 1. action='search' — Looks up a subject by join code and returns its info for preview
 * 2. action='join' (default) — Creates a pending enrollment request
 * Uses service role to bypass RLS issues.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { joinCode, action } = body;

    if (!joinCode || typeof joinCode !== 'string') {
      return NextResponse.json(
        { error: 'يرجى إدخال رمز الانضمام' },
        { status: 400 }
      );
    }

    const code = joinCode.trim().toUpperCase();

    // 1. Verify the user is authenticated and get their profile
    // Try Authorization header first, then fall back to cookie-based auth
    // Both paths have a timeout to prevent infinite hanging on mobile/PWA
    let authUser = null;
    const authHeader = request.headers.get('authorization');

    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      const authVerification = supabaseServer.auth.getUser(token);
      const authTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
      const authResult = await Promise.race([authVerification, authTimeout]);
      if (authResult && 'data' in authResult) {
        const { data: { user: headerUser }, error: headerError } = authResult as Awaited<typeof authVerification>;
        if (!headerError && headerUser) {
          authUser = headerUser;
        }
      }
    }

    if (!authUser) {
      try {
        const serverClient = await getSupabaseServerClient();
        const cookieAuthVerification = serverClient.auth.getUser();
        const cookieAuthTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 5000));
        const cookieAuthResult = await Promise.race([cookieAuthVerification, cookieAuthTimeout]);
        if (cookieAuthResult && 'data' in cookieAuthResult) {
          const { data: { user: cookieUser }, error: cookieError } = cookieAuthResult as Awaited<typeof cookieAuthVerification>;
          if (!cookieError && cookieUser) {
            authUser = cookieUser;
          }
        }
      } catch (err) {
        console.error('[join-subject] Cookie auth error:', err);
      }
    }

    if (!authUser) {
      return NextResponse.json(
        { error: 'يجب تسجيل الدخول أولاً' },
        { status: 401 }
      );
    }

    // Get student profile
    const { data: profile, error: profileError } = await supabaseServer
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .single();

    if (profileError || !profile) {
      return NextResponse.json(
        { error: 'لم يتم العثور على الملف الشخصي' },
        { status: 404 }
      );
    }

    if (profile.role !== 'student') {
      return NextResponse.json(
        { error: 'هذه الميزة متاحة للطلاب فقط' },
        { status: 403 }
      );
    }

    // v68: PENDING students (self-registered, not yet activated via payment)
    // must NOT be able to join subjects via the legacy join-code flow.
    // They must go through the activation page (link teacher → pay → activate).
    // Existing ACTIVE students (incl. agent-created) keep working.
    const accountStatus = (profile as { account_status?: string }).account_status ?? 'active';
    if (accountStatus !== 'active') {
      return NextResponse.json(
        {
          error:
            accountStatus === 'pending'
              ? 'يجب تفعيل حسابك أولاً عبر إكمال دورة الدفع قبل الانضمام للمقررات.'
              : 'حسابك موقوف. تواصل مع الإدارة.',
        },
        { status: 403 }
      );
    }

    // 2. Find subject by join_code (using service role to bypass RLS)
    const { data: subject, error: subjectError } = await supabaseServer
      .from('subjects')
      .select('id, name, description, color, teacher_id, join_code, price, currency')
      .eq('join_code', code)
      .single();

    if (subjectError || !subject) {
      return NextResponse.json(
        { error: 'لم يتم العثور على مقرر بهذا الرمز' },
        { status: 404 }
      );
    }

    // v257: the price that matters is what the student would actually pay, not
    // just subjects.price — a course can have a 0 headline price and sell only
    // through its plans. Same source as the order flow: the cheapest active
    // plan, falling back to the subject price.
    const { data: planRows } = await supabaseServer
      .from('subject_subscription_plans')
      .select('price, is_active')
      .eq('subject_id', subject.id)
      .eq('is_active', true);

    const joinPrice = effectiveJoinPrice({
      subjectPrice: (subject as { price?: number | null }).price,
      plans: planRows as Array<{ price?: number | null; is_active?: boolean | null }> | null,
    });

    // 3. Check for existing enrollments (all statuses)
    const { data: existingEnrollments, error: enrollmentsError } = await supabaseServer
      .from('subject_students')
      .select('status')
      .eq('subject_id', subject.id)
      .eq('student_id', profile.id);

    if (enrollmentsError) {
      console.error('[join-subject] Error checking existing enrollments:', enrollmentsError);
      return NextResponse.json(
        { error: 'حدث خطأ أثناء التحقق من التسجيلات الحالية' },
        { status: 500 }
      );
    }

    if (existingEnrollments && existingEnrollments.length > 0) {
      const existingStatus = existingEnrollments[0].status;

      if (existingStatus === 'approved') {
        return NextResponse.json(
          { error: 'أنت مسجل بالفعل في هذا المقرر' },
          { status: 409 }
        );
      }

      if (existingStatus === 'pending') {
        return NextResponse.json(
          { error: 'لديك طلب انضمام معلق بالفعل لهذا المقرر' },
          { status: 409 }
        );
      }

      if (existingStatus === 'rejected') {
        return NextResponse.json(
          { error: 'تم رفض طلب انضمامك السابق لهذا المقرر' },
          { status: 409 }
        );
      }
    }

    // SEARCH MODE: Return subject info for preview
    if (action === 'search') {
      // Fetch teacher name for preview
      let teacherName: string | undefined;
      if (subject.teacher_id) {
        const { data: teacher } = await supabaseServer
          .from('users')
          .select('name')
          .eq('id', subject.teacher_id)
          .single();
        teacherName = teacher?.name;
      }

      return NextResponse.json({
        subject: {
          id: subject.id,
          name: subject.name,
          description: subject.description,
          color: subject.color || '#0D9488',
          teacher_name: teacherName,
          price: joinPrice,
          currency: (subject as { currency?: string }).currency ?? 'EGP',
        },
      });
    }

    // v256: a paid course is never enrolled by a code alone. The student goes
    // through the same pending order + payment path the activation screen and
    // the available-courses dialog use; the approved enrolment is created by
    // the payment trigger. Existing enrolments were handled above and keep
    // whatever status they already have.
    const joinOutcome = decideJoinByCode({
      price: joinPrice,
      existingStatus: (existingEnrollments?.[0]?.status as string | undefined) ?? null,
    });
    if (joinOutcome.kind === 'payment_required') {
      return NextResponse.json(
        {
          error: 'هذا المقرر مدفوع. أكمل الدفع لتفعيل الاشتراك.',
          requires_payment: true,
          subject: {
            id: subject.id,
            name: subject.name,
            color: subject.color,
            teacher_id: subject.teacher_id,
            price: joinPrice,
            currency: (subject as { currency?: string | null }).currency ?? 'EGP',
          },
        },
        { status: 402 }
      );
    }

    // v104: JOIN MODE — Create the enrollment with 'approved' status
    // (was 'pending' which blocked students from seeing content until manual approval).
    // v92 deprecated the approval flow, so all new joins are immediate.
    const { data: newEnrollment, error: insertError } = await supabaseServer
      .from('subject_students')
      .insert({
        subject_id: subject.id,
        student_id: profile.id,
        status: 'approved',
        enrollment_method: 'self_join',
        enrolled_at: new Date().toISOString(),
      })
      .select()
      .single();

    if (insertError) {
      console.error('[join-subject] Error creating enrollment:', insertError);

      // Handle duplicate key error (race condition) — re-check the actual status
      if (insertError.code === '23505') {
        const { data: raceEnrollments } = await supabaseServer
          .from('subject_students')
          .select('status')
          .eq('subject_id', subject.id)
          .eq('student_id', profile.id)
          .limit(1);

        const raceStatus = raceEnrollments?.[0]?.status;
        if (raceStatus === 'approved') {
          return NextResponse.json(
            { error: 'أنت مسجل بالفعل في هذا المقرر' },
            { status: 409 }
          );
        }
        if (raceStatus === 'pending') {
          return NextResponse.json(
            { error: 'لديك طلب انضمام معلق بالفعل لهذا المقرر' },
            { status: 409 }
          );
        }
        if (raceStatus === 'rejected') {
          return NextResponse.json(
            { error: 'تم رفض طلب انضمامك السابق لهذا المقرر' },
            { status: 409 }
          );
        }
        // Fallback generic message if status couldn't be determined
        return NextResponse.json(
          { error: 'أنت مسجل بالفعل في هذا المقرر' },
          { status: 409 }
        );
      }

      return NextResponse.json(
        { error: 'حدث خطأ أثناء طلب الانضمام' },
        { status: 500 }
      );
    }

    // Notify the teacher about the new join request
    if (subject.teacher_id) {
      await notifyUser(
        subject.teacher_id,
        'enrollment',
        'طلب انضمام جديد',
        `طلب الطالب ${profile.name || 'طالب'} الانضمام إلى مقرر "${subject.name}"`,
        `subject:${subject.id}:students`
      );
    }

    // Also notify co-teachers
    try {
      const { data: coTeachers } = await supabaseServer
        .from('subject_teachers')
        .select('teacher_id')
        .eq('subject_id', subject.id)
        .eq('role', 'co_teacher');
      if (coTeachers && coTeachers.length > 0) {
        await notifyUsers(
          coTeachers.map((ct: { teacher_id: string }) => ct.teacher_id),
          'enrollment',
          'طلب انضمام جديد',
          `طلب الطالب ${profile.name || 'طالب'} الانضمام إلى مقرر "${subject.name}"`,
          `subject:${subject.id}:students`
        );
      }
    } catch {
      // subject_teachers table may not exist yet — ignore
    }

    return NextResponse.json({
      success: true,
      message: 'تم إرسال طلب الانضمام بنجاح. في انتظار موافقة المعلم.',
      enrollment: newEnrollment,
      subject: {
        name: subject.name,
        color: subject.color,
        teacher_id: subject.teacher_id,
      },
    });
  } catch (err) {
    console.error('[join-subject] Unexpected error:', err);
    return NextResponse.json(
      { error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
