import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/admin/enrollments/pending
 *
 * Enrolments a teacher created by hand for a PAID course. They land as
 * `pending` and stay closed until an administrator approves them here — this
 * list is the screen that makes that approval possible.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data: rows, error } = await supabaseServer
    .from('subject_students')
    .select('id, subject_id, student_id, enrolled_at')
    .eq('status', 'pending')
    .eq('enrollment_method', 'teacher_add')
    .order('enrolled_at', { ascending: false })
    .limit(200);

  if (error) {
    console.error('[admin/enrollments/pending] query failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر تحميل الاشتراكات المعلّقة' }, { status: 500 });
  }

  const pending = (rows ?? []) as Array<{ id: string; subject_id: string; student_id: string; enrolled_at: string | null }>;
  if (pending.length === 0) {
    return NextResponse.json({ success: true, enrollments: [] });
  }

  const subjectIds = Array.from(new Set(pending.map((r) => r.subject_id)));
  const studentIds = Array.from(new Set(pending.map((r) => r.student_id)));

  const { data: subjectRows } = await supabaseServer
    .from('subjects')
    .select('id, name, teacher_id')
    .in('id', subjectIds);
  const subjects = (subjectRows ?? []) as Array<{ id: string; name: string; teacher_id: string | null }>;

  const teacherIds = Array.from(new Set(subjects.map((s) => s.teacher_id).filter(Boolean))) as string[];
  const { data: userRows } = await supabaseServer
    .from('users')
    .select('id, name')
    .in('id', Array.from(new Set([...studentIds, ...teacherIds])));
  const nameById = new Map<string, string>();
  for (const u of (userRows ?? []) as Array<{ id: string; name: string | null }>) {
    nameById.set(u.id, u.name ?? '');
  }

  const subjectById = new Map(subjects.map((s) => [s.id, s]));

  return NextResponse.json({
    success: true,
    enrollments: pending.map((row) => {
      const subject = subjectById.get(row.subject_id);
      return {
        id: row.id,
        student_id: row.student_id,
        student_name: nameById.get(row.student_id) ?? '',
        subject_id: row.subject_id,
        subject_name: subject?.name ?? '',
        teacher_name: subject?.teacher_id ? nameById.get(subject.teacher_id) ?? '' : '',
        requested_at: row.enrolled_at,
      };
    }),
  });
}
