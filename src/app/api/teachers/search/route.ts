import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/teachers/search?code=XXXX
 *
 * Read-only lookup for the student's "find a teacher" search: the teacher and
 * the courses of theirs a student may subscribe to right now.
 *
 * It writes nothing — no `teacher_student_links` row, no prospect. The link is
 * created by `trg_ensure_teacher_link_on_enrollment` when the student actually
 * subscribes to one of these courses, which is the point: browsing a teacher
 * should not create a relationship.
 */
export async function GET(request: NextRequest) {
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const code = (request.nextUrl.searchParams.get('code') ?? '').trim().toUpperCase();
  if (!code) {
    return NextResponse.json({ success: false, error: 'أدخل رمز المدرس' }, { status: 400 });
  }

  const { data: teacherRow, error: teacherErr } = await supabaseServer
    .from('users')
    .select('id, name, avatar_url, teacher_code, role')
    .eq('teacher_code', code)
    .maybeSingle();

  if (teacherErr) {
    console.error('[teachers/search] lookup failed:', teacherErr.message);
    return NextResponse.json({ success: false, error: 'تعذّر البحث عن المدرس' }, { status: 500 });
  }
  const teacher = teacherRow as { id: string; name: string | null; avatar_url: string | null; teacher_code: string; role: string } | null;
  if (!teacher || teacher.role !== 'teacher') {
    return NextResponse.json({ success: false, error: 'لم يتم العثور على مدرس بهذا الرمز' }, { status: 404 });
  }

  const { data: banned } = await supabaseServer
    .from('banned_users')
    .select('id, is_active, ban_until')
    .eq('id', teacher.id)
    .maybeSingle();
  const banRow = banned as { is_active: boolean | null; ban_until: string | null } | null;
  const bannedNow = Boolean(banRow)
    && banRow!.is_active !== false
    && (!banRow!.ban_until || new Date(banRow!.ban_until) > new Date());
  if (bannedNow) {
    return NextResponse.json({ success: false, error: 'هذا المدرس موقوف. تواصل مع الإدارة.' }, { status: 403 });
  }

  const { data: subjectRows } = await supabaseServer
    .from('subjects')
    .select('id, name, description, level, sub_level, price, currency, is_paused, subscription_open')
    .eq('teacher_id', teacher.id)
    .eq('is_paused', false)
    .eq('subscription_open', true)
    .order('name', { ascending: true });

  const courses = ((subjectRows ?? []) as Array<{
    id: string; name: string; description: string | null; level: string | null; sub_level: string | null;
    price: number | null; currency: string | null;
  }>).map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    level: s.level,
    sub_level: s.sub_level,
    price: Number(s.price ?? 0),
    currency: s.currency ?? 'EGP',
  }));

  return NextResponse.json({
    success: true,
    teacher: { id: teacher.id, name: teacher.name, avatar_url: teacher.avatar_url, teacher_code: teacher.teacher_code },
    courses,
  });
}
