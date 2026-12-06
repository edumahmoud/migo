import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { resolveProfileVisibility } from '@/lib/profile-visibility';

/**
 * GET /api/profile/[userId]/stats
 *
 * Real counters for the profile page's stat cards. Nothing is hardcoded:
 * every number is a COUNT(*) over rows that already exist for that user.
 *
 *   student : courses (approved enrolments) · quizzes (graded attempts) · files
 *   teacher : courses (owned subjects)      · students (approved links) · quizzes
 *   admin   : users (platform)              · courses (platform)       · pending link requests
 *
 * Only the profile owner, admins and teachers may read them.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const { userId } = await params;

  const { data: targetRow } = await supabaseServer
    .from('users')
    .select('id, role, show_stats, profile_visibility')
    .eq('id', userId)
    .maybeSingle();

  if (!targetRow) {
    return NextResponse.json({ success: false, error: 'المستخدم غير موجود' }, { status: 404 });
  }

  const target = targetRow as {
    id: string;
    role: string;
    show_stats?: boolean | null;
    profile_visibility?: unknown;
  };
  const isOwner = auth.user.id === userId;

  if (!isOwner) {
    const { data: viewerRow } = await supabaseServer
      .from('users')
      .select('role')
      .eq('id', auth.user.id)
      .maybeSingle();
    const viewerRole = (viewerRow as { role?: string } | null)?.role ?? '';
    if (!['admin', 'superadmin', 'teacher'].includes(viewerRole)) {
      return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
    }
    // v237: the owner decides whether others see their counters. Admins always do.
    const viewerIsAdmin = viewerRole === 'admin' || viewerRole === 'superadmin';
    if (!viewerIsAdmin && !resolveProfileVisibility(target).stats) {
      return NextResponse.json({ success: true, visible: false, counts: {} });
    }
  }

  const head = { count: 'exact' as const, head: true };
  const counts: Record<string, number | null> = {
    courses: null,
    students: null,
    quizzes: null,
    files: null,
    users: null,
    pending: null,
  };

  if (target.role === 'student') {
    const [courses, quizzes, files] = await Promise.all([
      supabaseServer.from('subject_students').select('id', head).eq('student_id', userId).eq('status', 'approved'),
      supabaseServer.from('scores').select('id', head).eq('student_id', userId),
      supabaseServer.from('user_files').select('id', head).eq('user_id', userId),
    ]);
    counts.courses = courses.count ?? 0;
    counts.quizzes = quizzes.count ?? 0;
    counts.files = files.count ?? 0;
  } else if (target.role === 'teacher') {
    const [courses, enrolled, quizzes] = await Promise.all([
      supabaseServer.from('subjects').select('id', head).eq('teacher_id', userId),
      // Students of this teacher = an approved enrollment in one of their
      // courses. The link stays approved after a refund, so counting links
      // counted students who no longer have any course with this teacher.
      supabaseServer.from('subject_students').select('student_id, subjects!inner(teacher_id)').eq('status', 'approved').eq('subjects.teacher_id', userId),
      supabaseServer.from('quizzes').select('id', head).eq('user_id', userId),
    ]);
    counts.courses = courses.count ?? 0;
    counts.students = new Set(((enrolled.data ?? []) as Array<{ student_id: string }>).map((r) => r.student_id)).size;
    counts.quizzes = quizzes.count ?? 0;
  } else {
    const [users, courses, pending] = await Promise.all([
      supabaseServer.from('users').select('id', head),
      supabaseServer.from('subjects').select('id', head),
      supabaseServer.from('teacher_student_links').select('id', head).eq('status', 'pending'),
    ]);
    counts.users = users.count ?? 0;
    counts.courses = courses.count ?? 0;
    counts.pending = pending.count ?? 0;
  }

  return NextResponse.json({ success: true, visible: true, role: target.role, counts });
}
