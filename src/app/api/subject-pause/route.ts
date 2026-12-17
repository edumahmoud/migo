import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, getUserRole } from '@/lib/auth-helpers';

// -------------------------------------------------------
// POST /api/subject-pause — Toggle subject pause/activate
// Body: { subjectId, isPaused }
// -------------------------------------------------------
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) {
      return NextResponse.json({ error: authResult.error }, { status: authResult.status });
    }

    const body = await request.json();
    const { subjectId, isPaused } = body;

    if (!subjectId) {
      return NextResponse.json({ error: API_ERRORS.SUBJECT_ID_REQUIRED, code: 'SUBJECT_ID_REQUIRED' }, { status: 400 });
    }

    if (typeof isPaused !== 'boolean') {
      return NextResponse.json({ error: API_ERRORS.IS_PAUSED_INVALID, code: 'IS_PAUSED_INVALID' }, { status: 400 });
    }

    // Verify the user is the teacher or a co-teacher of this subject
    const { data: subject, error: fetchError } = await supabaseServer
      .from('subjects')
      .select('teacher_id')
      .eq('id', subjectId)
      .single();

    if (fetchError || !subject) {
      return NextResponse.json({ error: API_ERRORS.SUBJECT_NOT_FOUND, code: 'SUBJECT_NOT_FOUND' }, { status: 404 });
    }

    // Check if user is the main teacher
    if (subject.teacher_id === authResult.user.id) {
      // Allowed
    } else {
      // Check if user is a co-teacher
      const { data: coTeacher } = await supabaseServer
        .from('subject_teachers')
        .select('id')
        .eq('subject_id', subjectId)
        .eq('teacher_id', authResult.user.id)
        .single();

      if (!coTeacher) {
        // Platform admins can suspend/activate any subject (admin dashboard)
        const role = await getUserRole(authResult.user.id);
        const appRole = authResult.user.app_metadata?.role as string | undefined;
        if (role !== 'admin' && role !== 'superadmin' && appRole !== 'superadmin') {
          return NextResponse.json({ error: API_ERRORS.SUBJECT_PAUSE_FORBIDDEN, code: 'SUBJECT_PAUSE_FORBIDDEN' }, { status: 403 });
        }
      }
    }

    const { error } = await supabaseServer
      .from('subjects')
      .update({ is_paused: isPaused, updated_at: new Date().toISOString() })
      .eq('id', subjectId);

    if (error) {
      console.error('Error toggling subject pause:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, isPaused });
  } catch (err) {
    console.error('POST /api/subject-pause error:', err);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
