import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { loadStudentLocks, lessonLockReason, lockMessage } from '@/lib/quiz-gate-server';
import { isPass } from '@/lib/quiz-gate';

// =====================================================
// POST /api/lessons/[id]/progress
// =====================================================
// Records student progress on a lesson.
//
// Body (all optional — at least one must be provided):
//   { action: 'view' | 'complete' | 'reset' }
//     - 'view'    → marks as 'in_progress' if not yet started (idempotent)
//     - 'complete'→ marks as 'completed' (sets completed_at via trigger)
//     - 'reset'   → reverts to 'not_started' (clears completed_at)
//
// Returns: { progress: { status, completed_at, last_accessed_at, ... } }
//
// Authorization:
//   - Student must be authenticated.
//   - Student must be enrolled in the subject (or be admin/teacher).
//   - RLS policy on lesson_progress ensures students can only write their own rows.
// =====================================================

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const role = await getUserRole(userId);
    const { id: lessonId } = await params;

    if (!lessonId) {
      return NextResponse.json({ error: API_ERRORS.LESSON_ID_REQUIRED, code: 'LESSON_ID_REQUIRED' }, { status: 400 });
    }

    let body: { action?: string; student_id?: string };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: API_ERRORS.INVALID_JSON, code: 'INVALID_JSON' }, { status: 400 });
    }

    const action = body.action ?? 'view';
    if (!['view', 'complete', 'reset'].includes(action)) {
      return NextResponse.json({ error: API_ERRORS.PROGRESS_ACTION_INVALID, code: 'PROGRESS_ACTION_INVALID' }, { status: 400 });
    }

    // Fetch the lesson to verify it exists and get subject_id + unit_id
    const { data: lesson, error: lessonErr } = await supabaseServer
      .from('lessons')
      .select('id, subject_id, unit_id, status')
      .eq('id', lessonId)
      .maybeSingle();

    if (lessonErr || !lesson) {
      return NextResponse.json({ error: API_ERRORS.LESSON_NOT_FOUND, code: 'LESSON_NOT_FOUND' }, { status: 404 });
    }

    const isAdmin = role === 'admin' || role === 'superadmin';
    const isTeacher = role === 'teacher';

    // Verify enrollment (for students)
    if (!isAdmin && !isTeacher) {
      const { data: enrollment } = await supabaseServer
        .from('subject_students')
        .select('id')
        .eq('subject_id', lesson.subject_id)
        .eq('student_id', userId)
        .maybeSingle();
      if (!enrollment) {
        return NextResponse.json({ error: API_ERRORS.NOT_ENROLLED, code: 'NOT_ENROLLED' }, { status: 403 });
      }
    }

    // A teacher may mark a lesson complete for one of their students; that is the override, so it
    // skips the locks below. Everybody else writes their own row and only for a lesson they may open.
    const targetStudentId = typeof body.student_id === 'string' && body.student_id ? body.student_id : userId;
    const isOverride = targetStudentId !== userId && (isTeacher || isAdmin);

    if (!isAdmin && !isTeacher && action !== 'reset') {
      const locks = await loadStudentLocks(supabaseServer, { studentId: userId, subjectId: lesson.subject_id });
      const reason = lessonLockReason(locks, { id: lesson.id, unit_id: lesson.unit_id ?? null });
      if (reason) {
        return NextResponse.json({ success: false, code: 'lesson_locked', error: lockMessage(reason) }, { status: 403 });
      }
    }

    // Completion is not a claim. When the lesson has a quiz, the student's own «تم» only stands once
    // that quiz has a passing attempt at the quiz's mark; a lesson with no quiz is completed by the
    // student who opened it. A teacher's override is the exception, by design.
    if (action === 'complete' && !isOverride && !isAdmin && !isTeacher) {
      const { data: lessonQuizzes } = await supabaseServer
        .from('quizzes').select('id, pass_threshold').eq('lesson_id', lesson.id);
      const quizRows = (lessonQuizzes ?? []) as Array<{ id: string; pass_threshold?: number | null }>;
      if (quizRows.length > 0) {
        const { data: attempts } = await supabaseServer
          .from('scores').select('quiz_id, score, total').eq('student_id', userId)
          .in('quiz_id', quizRows.map((q) => q.id));
        const rows = (attempts ?? []) as Array<{ quiz_id: string; score: number | null; total: number | null }>;
        const passed = quizRows.some((q) => rows.some((r) => r.quiz_id === q.id && isPass(r.score, r.total, q.pass_threshold)));
        if (!passed) {
          return NextResponse.json(
            { success: false, code: 'evidence_required', error: 'أكمل اختبار الدرس واجتزه أولًا ليُحسب الدرس مكتملًا' },
            { status: 403 },
          );
        }
      }
    }

    if (isOverride && isTeacher) {
      // The teacher must actually teach this subject.
      const { data: taught } = await supabaseServer
        .from('subjects').select('teacher_id').eq('id', lesson.subject_id).maybeSingle();
      if ((taught as { teacher_id?: string } | null)?.teacher_id !== userId) {
        return NextResponse.json({ error: 'غير مصرح' }, { status: 403 });
      }
    }

    // Determine the new status based on action
    let newStatus: string;
    let completedAt: string | null = null;
    if (action === 'complete') {
      newStatus = 'completed';
      completedAt = new Date().toISOString();
    } else if (action === 'reset') {
      newStatus = 'not_started';
    } else {
      // 'view' — set to in_progress if not yet started or not completed
      newStatus = 'in_progress';
    }

    // Upsert into lesson_progress (UNIQUE student_id + lesson_id ensures no duplicates)
    const upsertPayload = {
      student_id: targetStudentId,
      lesson_id: lessonId,
      subject_id: lesson.subject_id,
      unit_id: lesson.unit_id || null,
      status: newStatus,
      completed_at: completedAt,
      last_accessed_at: new Date().toISOString(),
      started_at: new Date().toISOString(),
    };

    const { data: progress, error: upsertErr } = await supabaseServer
      .from('lesson_progress')
      .upsert(upsertPayload, { onConflict: 'student_id,lesson_id' })
      .select()
      .single();

    if (upsertErr) {
      console.error('[Lessons Progress API] Upsert error:', upsertErr.message);
      return NextResponse.json(
        { error: API_ERRORS.PROGRESS_RECORD_FAILED, code: 'PROGRESS_RECORD_FAILED' },
        { status: 500 },
      );
    }

    return NextResponse.json({ progress });
  } catch (error) {
    console.error('[Lessons Progress API] Unexpected error:', error);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

// =====================================================
// GET /api/lessons/[id]/progress
// =====================================================
// Returns the current user's progress on a single lesson.
// Useful for the lesson viewer to show "✓ Completed" state.
// =====================================================

export async function GET(request: NextRequest, { params }: RouteParams) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const { id: lessonId } = await params;

    if (!lessonId) {
      return NextResponse.json({ error: API_ERRORS.LESSON_ID_REQUIRED, code: 'LESSON_ID_REQUIRED' }, { status: 400 });
    }

    const { data: progress, error } = await supabaseServer
      .from('lesson_progress')
      .select('id, status, completed_at, last_accessed_at, started_at, time_spent_sec')
      .eq('student_id', userId)
      .eq('lesson_id', lessonId)
      .maybeSingle();

    if (error) {
      console.error('[Lessons Progress API] GET error:', error.message);
      return NextResponse.json({ error: API_ERRORS.PROGRESS_FETCH_FAILED, code: 'PROGRESS_FETCH_FAILED' }, { status: 500 });
    }

    return NextResponse.json({ progress: progress || { status: 'not_started' } });
  } catch (error) {
    console.error('[Lessons Progress API] GET unexpected error:', error);
    return NextResponse.json({ error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
