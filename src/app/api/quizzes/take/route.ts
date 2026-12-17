import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimit, validateRequest } from '@/lib/api-security';
import { sanitizeQuestions } from '@/lib/quiz-sanitize';
import { withQuestionIds } from '@/lib/quiz-question-id';
import type { QuizQuestion } from '@/lib/types';
import { checkFacePass } from '@/lib/face-pass';
import { loadStudentLocks, quizLockReason, lockMessage } from '@/lib/quiz-gate-server';

export const runtime = 'nodejs';

/**
 * POST /api/quizzes/take  { quizId, review? }
 * Returns the quiz. Owners and admins get the full quiz. A student gets the questions without the
 * answer key, except in review mode after they have submitted, when the teacher allows results and review.
 */
export async function POST(request: NextRequest) {
  try {
    const bad = validateRequest(request);
    if (bad) return bad;
    // Loose per-IP guard (shared school/mobile networks must not block each other); the real limit is per student below.
    const rlIp = checkRateLimit(request, undefined, 600);
    if (!rlIp.allowed) return NextResponse.json({ success: false, error: 'طلبات كثيرة جداً' }, { status: 429 });
    const auth = await authenticateRequest(request);
    if (!auth.success) return authErrorResponse(auth);
    const uid = auth.user.id;
    const rl = checkRateLimit(request, uid, 30);
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'طلبات كثيرة جداً' }, { status: 429 });

    const body = await request.json().catch(() => ({}));
    const quizId = body?.quizId;
    const review = body?.review === true;
    if (typeof quizId !== 'string') return NextResponse.json({ success: false, error: 'quizId مطلوب' }, { status: 400 });

    const [quizRes, role] = await Promise.all([
      Promise.resolve(supabaseServer.from('quizzes').select('*').eq('id', quizId).single()),
      getUserRole(uid),
    ]);
    const { data: quiz, error } = quizRes;
    if (error || !quiz) return NextResponse.json({ success: false, error: 'الاختبار غير موجود' }, { status: 404 });

    const isStaff = quiz.user_id === uid || role === 'admin' || role === 'superadmin';
    let full = isStaff;

    if (!isStaff) {
      const { data: link } = await supabaseServer
        .from('teacher_student_links').select('id').eq('teacher_id', quiz.user_id).eq('student_id', uid).eq('status', 'approved').maybeSingle();
      if (!link) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
      // A quiz that sits behind a gate its own lesson or unit holds does not open, even by calling
      // this route directly. Review mode stays open: the student already has that attempt.
      if (!review && quiz.subject_id) {
        const locks = await loadStudentLocks(supabaseServer, { studentId: uid, subjectId: quiz.subject_id });
        const reason = quizLockReason(locks, { lesson_id: quiz.lesson_id ?? null, unit_id: quiz.unit_id ?? null });
        if (reason) {
          return NextResponse.json({ success: false, code: 'quiz_locked', error: lockMessage(reason) }, { status: 403 });
        }
      }
      // Official exam with camera check: no questions without a pass the server issued after a live face match.
      if (!review && quiz.require_face === true && !checkFacePass(body?.facePass, uid, `exam:${quizId}`)) {
        return NextResponse.json({ success: false, code: 'face_required', error: 'هذا الاختبار يحتاج التحقق بالوجه' }, { status: 403 });
      }
      if (review && quiz.show_review !== false && quiz.show_results !== false) {
        const { count } = await supabaseServer.from('scores').select('id', { count: 'exact', head: true }).eq('quiz_id', quizId).eq('student_id', uid);
        if ((count || 0) > 0) full = true;
      }
      // A retake is still possible: showing the key now would let the next attempt be a copy of it.
      if (full && review && quiz.allow_retake === true && quiz.hide_key_on_retake !== false) full = false;
    }

    // Server-side clock for a timed quiz: opening it writes the attempt row the submit is judged by.
    let attempt: { id: string; ends_at: string | null } | null = null;
    if (!isStaff && quiz.enforce_duration === true && !review) {
      const minutes = Number(quiz.duration ?? 0);
      const { data: open } = await supabaseServer
        .from('quiz_attempt_starts')
        .select('id, ends_at')
        .eq('quiz_id', quizId).eq('student_id', uid).is('submitted_at', null)
        .order('started_at', { ascending: false }).limit(1).maybeSingle();
      const existing = open as { id: string; ends_at: string | null } | null;
      if (existing) {
        attempt = existing;
      } else {
        const endsAt = minutes > 0 ? new Date(Date.now() + minutes * 60_000).toISOString() : null;
        const { data: created } = await supabaseServer
          .from('quiz_attempt_starts')
          .insert({ quiz_id: quizId, student_id: uid, ends_at: endsAt })
          .select('id, ends_at').single();
        attempt = (created as { id: string; ends_at: string | null } | null) ?? null;
      }
    }

    const questions: QuizQuestion[] = Array.isArray(quiz.questions) ? quiz.questions : [];
    // Every question carries its stable id so the client can answer by identity
    // rather than by position, whatever order it shows them in.
    const shaped = full ? questions : sanitizeQuestions(questions);
    return NextResponse.json({
      success: true,
      quiz: { ...quiz, questions: withQuestionIds(shaped) },
      attempt,
    });
  } catch (e) {
    console.error('[quizzes/take]', e);
    return NextResponse.json({ success: false, error: 'خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
