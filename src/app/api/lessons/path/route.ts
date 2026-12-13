import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { loadStudentPath } from '@/lib/student-path';

export const runtime = 'nodejs';

/**
 * GET /api/lessons/path?subject_id=…&student_id=…
 *
 * Where a student is in a subject: every unit and lesson with what is complete, what is locked and
 * why, plus the course percentage and whether the course is complete. A student may ask for their own
 * path; a teacher may ask for a student of a subject they teach; an admin for anyone.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const uid = auth.user.id;

  const { searchParams } = new URL(request.url);
  const subjectId = searchParams.get('subject_id');
  const studentId = searchParams.get('student_id') || uid;
  if (!subjectId) return NextResponse.json({ success: false, error: 'subject_id مطلوب' }, { status: 400 });

  if (studentId !== uid) {
    const role = await getUserRole(uid);
    const isAdmin = role === 'admin' || role === 'superadmin';
    if (!isAdmin) {
      const { data: subject } = await supabaseServer
        .from('subjects').select('teacher_id').eq('id', subjectId).maybeSingle();
      const owns = (subject as { teacher_id?: string } | null)?.teacher_id === uid;
      if (!owns) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
    }
  }

  const path = await loadStudentPath(supabaseServer, { studentId, subjectId });
  return NextResponse.json({ success: true, path });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
