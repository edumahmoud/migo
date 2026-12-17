import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { getBannedTeacherIds } from '@/lib/banned-teachers';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

/**
 * GET /api/student/activation/courses
 *
 * Lists courses the PENDING student can subscribe to (filtered to teachers
 * they're linked to via teacher_student_links.status='approved').
 *
 * Real price is taken from the subjects table (server-side source of truth —
 * the client can never manipulate price).
 */
export async function GET(request: NextRequest) {
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  const studentId = auth.user.id;

  // The same lookup surface as link-teacher: cap how many code searches one student
  // can run, so sequential codes cannot be walked at speed.
  const limit = await checkRateLimitDistributed(request, {
    userId: auth.user.id,
    maxRequests: 20,
    windowMs: 10 * 60_000,
    scope: 'activation-course-lookup',
  });
  if (!limit.allowed) {
    return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });
  }

  // ── Course-code lookup ──
  // The pre-activation screen can search by course code instead of teacher code.
  // A code match is returned on its own and creates nothing: the student buys the
  // course, and the enrollment trigger creates the approved teacher link only after
  // that purchase is confirmed.
  const codeParam = (request.nextUrl.searchParams.get('code') ?? '').trim().toUpperCase();
  if (codeParam) {
    const { data: found, error: findErr } = await supabaseServer
      .from('subjects')
      .select('id, name, description, level, sub_level, price, currency, join_code, teacher_id, is_paused, subscription_open, created_at')
      .eq('join_code', codeParam)
      .maybeSingle();

    if (findErr) {
      return NextResponse.json({ success: false, error: 'تعذّر البحث عن المقرر' }, { status: 500 });
    }
    if (!found) {
      return NextResponse.json({ success: false, error: 'لا يوجد مقرر بهذا الكود' }, { status: 404 });
    }

    const subject = found as {
      id: string; name: string; description: string | null; level: string | null; sub_level: string | null;
      price: number; currency: string; join_code: string | null; teacher_id: string;
      is_paused: boolean; subscription_open: boolean; created_at: string;
    };

    if (subject.is_paused || !subject.subscription_open) {
      return NextResponse.json({ success: false, error: 'الاشتراك في هذا المقرر غير متاح حالياً' }, { status: 409 });
    }

    const bannedTeachers = await getBannedTeacherIds([subject.teacher_id]);
    if (bannedTeachers.has(subject.teacher_id)) {
      return NextResponse.json({ success: false, error: 'لا يوجد مقرر بهذا الكود' }, { status: 404 });
    }

    // Teacher code is returned so checkout can record the lookup row the orders API
    // needs; the approved link itself comes from the enrollment trigger after payment.
    const { data: teacher } = await supabaseServer
      .from('users')
      .select('id, name, teacher_code')
      .eq('id', subject.teacher_id)
      .maybeSingle();

    return NextResponse.json({
      success: true,
      courses: [{
        id: subject.id,
        name: subject.name,
        description: subject.description,
        level: subject.level,
        sub_level: subject.sub_level,
        price: Number(subject.price),
        currency: subject.currency,
        join_code: subject.join_code,
        teacher_id: subject.teacher_id,
        is_paused: subject.is_paused,
        subscription_open: subject.subscription_open,
      }],
      teacher: (teacher as { id: string; name: string; teacher_code: string | null } | null) ?? null,
    });
  }

  // ── Teacher-code lookup (read-only) ──
  // Searching by teacher code creates nothing: no teacher_student_links row, no
  // order. The 'prospect' row is written at the buy tap and the approved link
  // only after a confirmed payment.
  const teacherParam = (request.nextUrl.searchParams.get('teacher') ?? '').trim().toUpperCase();
  if (teacherParam) {
    const { data: teacherRow, error: teacherErr } = await supabaseServer
      .from('users')
      .select('id, name, teacher_code, role, avatar_url')
      .eq('teacher_code', teacherParam)
      .maybeSingle();

    if (teacherErr) {
      return NextResponse.json({ success: false, error: 'تعذّر البحث عن المعلم' }, { status: 500 });
    }
    if (!teacherRow || (teacherRow as { role?: string }).role !== 'teacher') {
      return NextResponse.json({ success: false, error: 'لا يوجد معلم بهذا الكود' }, { status: 404 });
    }

    const teacher = teacherRow as { id: string; name: string | null; teacher_code: string | null; avatar_url: string | null };
    const banned = await getBannedTeacherIds([teacher.id]);
    if (banned.has(teacher.id)) {
      return NextResponse.json({ success: false, error: 'لا يوجد معلم بهذا الكود' }, { status: 404 });
    }

    const { data: subjectRows, error: subjectsErr } = await supabaseServer
      .from('subjects')
      .select('id, name, description, level, sub_level, price, currency, join_code, teacher_id, is_paused, subscription_open, created_at')
      .eq('teacher_id', teacher.id)
      .eq('is_paused', false)
      .eq('subscription_open', true)
      .order('created_at', { ascending: false });

    if (subjectsErr) {
      return NextResponse.json({ success: false, error: 'تعذّر تحميل مقررات المعلم' }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      teacher: { id: teacher.id, name: teacher.name, teacher_code: teacher.teacher_code, avatar_url: teacher.avatar_url },
      courses: ((subjectRows ?? []) as Array<{
        id: string; name: string; description: string | null; level: string | null; sub_level: string | null;
        price: number; currency: string; join_code: string | null; teacher_id: string;
        is_paused: boolean; subscription_open: boolean;
      }>).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        level: s.level,
        sub_level: s.sub_level,
        price: Number(s.price),
        currency: s.currency,
        join_code: s.join_code,
        teacher_id: s.teacher_id,
        teacher_name: teacher.name,
      })),
    });
  }

  // 1. Get the student's approved teacher links.
  const { data: links } = await supabaseServer
    .from('teacher_student_links')
    .select('teacher_id')
    .eq('student_id', studentId)
    .in('status', ['approved', 'prospect']);

  const teacherIds = ((links ?? []) as Array<{ teacher_id: string }>).map((l) => l.teacher_id);

  if (teacherIds.length === 0) {
    return NextResponse.json({ success: true, courses: [] });
  }

  // 2. Get courses for those teachers that are open for subscription.
  const { data: subjects, error } = await supabaseServer
    .from('subjects')
    .select(
      'id, name, description, level, sub_level, price, currency, join_code, teacher_id, is_paused, subscription_open, created_at'
    )
    .in('teacher_id', teacherIds)
    .eq('is_paused', false)
    .eq('subscription_open', true)
    .order('created_at', { ascending: false });

  if (error) {
    return NextResponse.json({ success: false, error: 'فشل تحميل المقررات' }, { status: 500 });
  }

  // A banned teacher's courses are hidden from the catalogue (existing students keep access).
  const bannedTeachers = await getBannedTeacherIds(((subjects ?? []) as Array<{ teacher_id: string }>).map((s) => s.teacher_id));
  const visibleSubjects = (subjects ?? []).filter((s) => !bannedTeachers.has((s as { teacher_id: string }).teacher_id));

  const courses = ((visibleSubjects ?? []) as Array<{
    id: string;
    name: string;
    description: string | null;
    level: string | null;
    sub_level: string | null;
    price: number;
    currency: string;
    join_code: string | null;
    teacher_id: string;
    is_paused: boolean;
    subscription_open: boolean;
    created_at: string;
  }>).map((s) => ({
    id: s.id,
    name: s.name,
    description: s.description,
    level: s.level,
    sub_level: s.sub_level,
    price: Number(s.price),
    currency: s.currency,
    join_code: s.join_code,
    teacher_id: s.teacher_id,
    is_paused: s.is_paused,
    subscription_open: s.subscription_open,
  }));

  return NextResponse.json({ success: true, courses });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
