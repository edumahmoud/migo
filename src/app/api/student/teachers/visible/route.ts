import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { getShowAllPublishedTeachers } from '@/lib/platform/teacher-visibility';

/**
 * GET /api/student/teachers/visible
 *
 * The teachers a student may browse right now. Which ones depends on the
 * platform switch:
 *   OFF (default) → only the teachers the student is linked to (approved).
 *   ON            → every published teacher: at least one course that is not
 *                   paused and is open for subscription.
 *
 * This is a browse list only. Teacher-code and course-code search do not go
 * through it, and it never writes a link or a prospect.
 */
export async function GET(request: NextRequest) {
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const showAll = await getShowAllPublishedTeachers();

  if (!showAll) {
    const { data: links, error } = await supabaseServer
      .from('teacher_student_links')
      .select('teacher_id')
      .eq('student_id', auth.user.id)
      .eq('status', 'approved');
    if (error) {
      console.error('[teachers/visible] link lookup failed:', error.message);
      return NextResponse.json({ success: false, error: 'تعذّر تحميل المعلمين' }, { status: 500 });
    }
    const ids = ((links ?? []) as Array<{ teacher_id: string }>).map((l) => l.teacher_id);
    if (ids.length === 0) {
      return NextResponse.json({ success: true, show_all_published_teachers: false, teachers: [] });
    }
    const { data: teachers } = await supabaseServer
      .from('users')
      .select('id, name, avatar_url, teacher_code')
      .in('id', ids);
    return NextResponse.json({
      success: true,
      show_all_published_teachers: false,
      teachers: teachers ?? [],
    });
  }

  // Every teacher with at least one published course.
  const { data: published, error: subjectError } = await supabaseServer
    .from('subjects')
    .select('teacher_id')
    .eq('is_paused', false)
    .eq('subscription_open', true);
  if (subjectError) {
    console.error('[teachers/visible] subject lookup failed:', subjectError.message);
    return NextResponse.json({ success: false, error: 'تعذّر تحميل المعلمين' }, { status: 500 });
  }
  const teacherIds = [...new Set(((published ?? []) as Array<{ teacher_id: string | null }>)
    .map((s) => s.teacher_id)
    .filter((id): id is string => Boolean(id)))];

  if (teacherIds.length === 0) {
    return NextResponse.json({ success: true, show_all_published_teachers: true, teachers: [] });
  }

  const { data: teachers, error: teacherError } = await supabaseServer
    .from('users')
    .select('id, name, avatar_url, teacher_code')
    .in('id', teacherIds)
    .eq('role', 'teacher');
  if (teacherError) {
    console.error('[teachers/visible] teacher lookup failed:', teacherError.message);
    return NextResponse.json({ success: false, error: 'تعذّر تحميل المعلمين' }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    show_all_published_teachers: true,
    teachers: teachers ?? [],
  });
}
