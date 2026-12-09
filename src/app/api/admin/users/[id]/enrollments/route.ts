import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/admin/users/[id]/enrollments
 *
 * The admin user card lists the seats a student actually holds: the course,
 * how the seat was taken (paid or an admin grant), and, for a grant, the day
 * the access ends. Read-only.
 */
type EnrollmentRow = {
  id: string;
  subject_id: string;
  status: string | null;
  enrollment_method: string | null;
  grant_expires_at: string | null;
  enrolled_at: string | null;
};

export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  const { data, error } = await supabaseServer
    .from('subject_students')
    .select('id, subject_id, status, enrollment_method, grant_expires_at, enrolled_at')
    .eq('student_id', id);

  if (error) {
    console.error('[admin/users/enrollments] read failed:', error.message);
    return NextResponse.json({ success: false, error: 'تعذّر تحميل اشتراكات الطالب' }, { status: 500 });
  }

  const rows = ((data ?? []) as EnrollmentRow[]).filter((row) => row.status === 'approved');
  const subjectIds = Array.from(new Set(rows.map((row) => row.subject_id)));
  const names = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data: subjects } = await supabaseServer
      .from('subjects')
      .select('id, name')
      .in('id', subjectIds);
    for (const subject of (subjects ?? []) as Array<{ id: string; name: string | null }>) {
      if (subject.name) names.set(subject.id, subject.name);
    }
  }

  return NextResponse.json({
    success: true,
    enrollments: rows.map((row) => ({
      id: row.id,
      subject_name: names.get(row.subject_id) ?? null,
      method: row.enrollment_method ?? null,
      grant_expires_at: row.grant_expires_at ?? null,
      enrolled_at: row.enrolled_at ?? null,
    })),
  });
}
