import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireEligibleStudent, authErrorResponse } from '@/lib/auth-helpers';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

/**
 * POST /api/student/activation/link-teacher
 *
 * Body: { teacherCode: string }
 *
 * Validates the teacher code and creates an APPROVED teacher_student_links row.
 * Distinct from the existing /api/link-teacher flow (which creates a PENDING link
 * requiring teacher approval) — the activation flow auto-approves because the
 * student is paying (the teacher has no reason to reject a paying student).
 *
 * Validation (server-side):
 *   - Code exists
 *   - Teacher exists + is active (not banned)
 *   - Student is pending or active, never suspended or unverified (requireEligibleStudent)
 *   - If a link already exists (any status), update it to 'approved'.
 *   - If no link, create one with status='approved', initiated_by='student'.
 */
const BodySchema = z.object({
  teacherCode: z.string().trim().min(1).max(40),
});

export async function POST(request: NextRequest) {
  const auth = await requireEligibleStudent(request);
  if (!auth.success) return authErrorResponse(auth);

  // Teacher codes are short and sequential, so this endpoint is the one place where
  // guessing is cheap. Cap the attempts per student before the lookup runs.
  const limit = await checkRateLimitDistributed(request, {
    userId: auth.user.id,
    maxRequests: 10,
    windowMs: 10 * 60_000,
    scope: 'activation-teacher-lookup',
  });
  if (!limit.allowed) {
    return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'الرمز غير صالح' },
      { status: 400 }
    );
  }

  // Lookup teacher by teacher_code (uppercase, exact match).
  const { data: teacher, error: teacherErr } = await supabaseServer
    .from('users')
    .select('id, name, email, role, teacher_code')
    .eq('teacher_code', parsed.data.teacherCode.toUpperCase())
    .maybeSingle();

  if (teacherErr) {
    return NextResponse.json({ success: false, error: 'تعذّر البحث عن المعلم' }, { status: 500 });
  }

  if (!teacher) {
    return NextResponse.json({ success: false, error: 'رمز المعلم غير صحيح' }, { status: 404 });
  }

  const teacherRow = teacher as { id: string; name: string | null; email: string; role: string; teacher_code: string };

  if (teacherRow.role !== 'teacher') {
    return NextResponse.json(
      { success: false, error: 'هذا الرمز لا ينتمي إلى معلم' },
      { status: 400 }
    );
  }

  // Check if teacher is banned (defense — admin may have banned them).
  const { data: bannedRecord } = await supabaseServer
    .from('banned_users')
    .select('id, is_active, ban_until')
    .eq('email', teacherRow.email)
    .maybeSingle();

  if (bannedRecord) {
    const isActive = (bannedRecord as { is_active: boolean | null }).is_active !== false;
    const banUntil = (bannedRecord as { ban_until: string | null }).ban_until;
    const isExpired = banUntil && new Date(banUntil) <= new Date();
    if (isActive && !isExpired) {
      return NextResponse.json(
        { success: false, error: 'هذا المعلم موقوف. تواصل مع الإدارة.' },
        { status: 403 }
      );
    }
  }

  // v186: no link until the first successful purchase. Record a
  // 'prospect' row (never downgrade an existing approved link).
  const studentId = auth.user.id;
  const { data: existingLink } = await supabaseServer
    .from('teacher_student_links')
    .select('id, teacher_id, student_id, status, initiated_by, created_at')
    .eq('teacher_id', teacherRow.id)
    .eq('student_id', studentId)
    .maybeSingle();

  let upserted: unknown = existingLink;
  if (!existingLink || (existingLink as { status: string }).status !== 'approved') {
    const { data: up, error: upsertErr } = await supabaseServer
      .from('teacher_student_links')
      .upsert(
        {
          teacher_id: teacherRow.id,
          student_id: studentId,
          status: 'prospect',
          initiated_by: 'student',
        },
        { onConflict: 'teacher_id,student_id' }
      )
      .select('id, teacher_id, student_id, status, initiated_by, created_at')
      .single();

    if (upsertErr) {
      return NextResponse.json(
        { success: false, error: 'فشل البحث عن المعلم: ' + upsertErr.message },
        { status: 500 }
      );
    }
    upserted = up;
  }

  return NextResponse.json({
    success: true,
    link: upserted,
    // The student needs the link, not the teacher's contact details: a code lookup
    // must not hand out an email address.
    teacher: { id: teacherRow.id },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
