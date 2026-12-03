import { NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import { notifyUser } from '@/lib/notifications-service';

/**
 * POST /api/link-teacher
 * Two modes:
 * 1. action='search' — Looks up a teacher by code and returns their info for preview
 * 2. action='link' (default) — Creates a pending link request
 * Uses service role to bypass RLS issues.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { teacherCode, action } = body;

    if (!teacherCode || typeof teacherCode !== 'string') {
      return NextResponse.json(
        { error: 'يرجى إدخال رمز المعلم' },
        { status: 400 }
      );
    }

    const code = teacherCode.trim().toUpperCase();

    // 1. Verify the user is authenticated and get their profile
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

    // v72 (W1 fix): SUSPENDED students must not be able to link teachers.
    const accountStatus = (profile as { account_status?: string }).account_status ?? 'active';
    if (accountStatus === 'suspended') {
      return NextResponse.json(
        { error: 'حسابك موقوف. تواصل مع الإدارة.' },
        { status: 403 }
      );
    }

    // v218: students who have not verified their phone yet cannot link
    // teachers (raw signups now land in this state until verification).
    if (accountStatus === 'pending_verification') {
      return NextResponse.json(
        { error: 'يجب تأكيد رقم هاتفك أولاً عبر تليجرام.' },
        { status: 403 }
      );
    }

    // 2. Find teacher by code (using service role to bypass RLS)
    const { data: teacher, error: teacherError } = await supabaseServer
      .from('users')
      .select('id, name, email, teacher_code, role, avatar_url')
      .eq('teacher_code', code)
      .eq('role', 'teacher')
      .single();

    if (teacherError || !teacher) {
      return NextResponse.json(
        { error: 'لم يتم العثور على معلم بهذا الرمز' },
        { status: 404 }
      );
    }

    // 3. Check for existing links (all statuses)
    const { data: existingLinks, error: linksError } = await supabaseServer
      .from('teacher_student_links')
      .select('status')
      .eq('teacher_id', teacher.id)
      .eq('student_id', profile.id);

    if (linksError) {
      console.error('[link-teacher] Error checking existing links:', linksError);
      return NextResponse.json(
        { error: 'حدث خطأ أثناء التحقق من الروابط الحالية' },
        { status: 500 }
      );
    }

    if (existingLinks && existingLinks.length > 0) {
      const existingStatus = existingLinks[0].status;

      if (existingStatus === 'approved') {
        return NextResponse.json(
          { error: 'أنت مرتبط بالفعل بهذا المعلم' },
          { status: 409 }
        );
      }

      // v186 — a student is linked to a teacher only after the first
      // successful purchase. Until then the row is a 'prospect' (lookup
      // only: lets the student see and buy that teacher's courses).
      if (existingStatus === 'prospect') {
        return NextResponse.json({
          success: true,
          message: `يمكنك الآن الاطلاع على مقررات المعلم ${teacher.name} والاشتراك فيها`,
          teacherName: teacher.name,
          prospect: true,
        });
      }

      if (existingStatus === 'pending' || existingStatus === 'rejected') {
        const { error: downgradeErr } = await supabaseServer
          .from('teacher_student_links')
          .update({ status: 'prospect' })
          .eq('teacher_id', teacher.id)
          .eq('student_id', profile.id);

        if (downgradeErr) {
          return NextResponse.json(
            { error: 'حدث خطأ أثناء تحديث الارتباط' },
            { status: 500 }
          );
        }

        return NextResponse.json({
          success: true,
          message: `يمكنك الآن الاطلاع على مقررات المعلم ${teacher.name} والاشتراك فيها`,
          teacherName: teacher.name,
          prospect: true,
        });
      }
    }

    // SEARCH MODE: return teacher info for preview
    if (action === 'search') {
      return NextResponse.json({
        teacher: {
          id: teacher.id,
          name: teacher.name,
          avatar_url: teacher.avatar_url,
          teacher_code: teacher.teacher_code,
        },
      });
    }

    // LINK MODE (default): v186 — NO link yet. Record a 'prospect' row so
    // the student can see and buy this teacher's courses. The link becomes
    // 'approved' automatically after the first successful purchase
    // (DB trigger on subject_students).
    const { error: insertError } = await supabaseServer
      .from('teacher_student_links')
      .upsert({
        teacher_id: teacher.id,
        student_id: profile.id,
        status: 'prospect',
        initiated_by: 'student',
      }, { onConflict: 'teacher_id,student_id' });

    if (insertError) {
      console.error('[link-teacher] Error creating prospect row:', insertError);
      return NextResponse.json(
        { error: 'حدث خطأ أثناء البحث عن المعلم' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `يمكنك الآن الاطلاع على مقررات المعلم ${teacher.name} والاشتراك فيها`,
      teacherName: teacher.name,
      prospect: true,
    });
  } catch (err) {
    console.error('[link-teacher] Unexpected error:', err);
    return NextResponse.json(
      { error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
