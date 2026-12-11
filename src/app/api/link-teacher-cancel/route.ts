import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest } from '@/lib/auth-helpers';

/**
 * POST /api/link-teacher-cancel
 * Cancel a pending link request or dismiss a rejected link request.
 * Students can cancel their own pending requests or dismiss rejected ones.
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { teacherId, action } = body; // action: 'cancel' | 'dismiss'

    if (!teacherId) {
      return NextResponse.json(
        { error: 'معرف المدرس مطلوب' },
        { status: 400 }
      );
    }

    // 1. Verify the user is authenticated
    // Try Authorization header first, then fall back to cookie-based auth
    // Verified through the shared helper: a banned account, an unverified one, one
    // that still owes a second factor, or a session that was ended cannot link or
    // unlink students and teachers. This route checked the token by itself before.
    const auth = await authenticateRequest(request as unknown as NextRequest);
    if (!auth.success) {
      return NextResponse.json({ error: auth.error }, { status: auth.status });
    }
    const authUser = auth.user;

    // 2. Find and validate the link
    const statusFilter = action === 'dismiss' ? 'rejected' : 'pending';
    const { data: link, error: linkError } = await supabaseServer
      .from('teacher_student_links')
      .select('id, status')
      .eq('teacher_id', teacherId)
      .eq('student_id', authUser.id)
      .eq('status', statusFilter)
      .single();

    if (linkError || !link) {
      return NextResponse.json(
        { error: 'لم يتم العثور على الطلب' },
        { status: 404 }
      );
    }

    // 3. Delete the link (using service role)
    const { error: deleteError } = await supabaseServer
      .from('teacher_student_links')
      .delete()
      .eq('id', link.id);

    if (deleteError) {
      console.error('[link-teacher-cancel] Error deleting link:', deleteError);
      return NextResponse.json(
        { error: 'حدث خطأ أثناء إلغاء الطلب' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: action === 'dismiss'
        ? 'تم إزالة الطلب المرفوض'
        : 'تم إلغاء طلب الارتباط',
    });
  } catch (err) {
    console.error('[link-teacher-cancel] Unexpected error:', err);
    return NextResponse.json(
      { error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
