import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimit, validateRequest } from '@/lib/api-security';
import { gradeAnswer, cairoWallClockToMs } from '@/lib/quiz-grading';
import type { QuizQuestion } from '@/lib/types';
import { checkFacePass } from '@/lib/face-pass';
import { isPass } from '@/lib/quiz-gate';
import { loadStudentLocks, quizLockReason, lockMessage } from '@/lib/quiz-gate-server';
import { mapAnswersToQuestions, type SubmittedAnswer } from '@/lib/quiz-answer-mapping';

export const maxDuration = 60;
export const runtime = 'nodejs';

/**
 * POST /api/quizzes/submit  { quizId, answers: [{ questionIndex, answer }] }
 * The server grades the raw answers and writes the score. The client never sends isCorrect or a score.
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

    const body = await request.json();
    const quizId = body?.quizId;
    const answers: SubmittedAnswer[] = Array.isArray(body?.answers) ? body.answers : [];
    if (typeof quizId !== 'string') return NextResponse.json({ success: false, error: 'quizId مطلوب' }, { status: 400 });

    const { data: quiz, error: qErr } = await supabaseServer.from('quizzes').select('*').eq('id', quizId).single();
    if (qErr || !quiz) return NextResponse.json({ success: false, error: 'الاختبار غير موجود' }, { status: 404 });
    const isOwner = quiz.user_id === uid;

    if (!isOwner) {
      const { data: link } = await supabaseServer
        .from('teacher_student_links').select('id').eq('teacher_id', quiz.user_id).eq('student_id', uid).eq('status', 'approved').maybeSingle();
      if (!link) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
      // The same lock the take route enforces: submitting directly must not score a quiz behind a held
      // lesson, and must not complete that lesson either.
      if (quiz.subject_id) {
        const locks = await loadStudentLocks(supabaseServer, { studentId: uid, subjectId: quiz.subject_id });
        const reason = quizLockReason(locks, { lesson_id: quiz.lesson_id ?? null, unit_id: quiz.unit_id ?? null });
        if (reason) {
          return NextResponse.json({ success: false, code: 'quiz_locked', error: lockMessage(reason) }, { status: 403 });
        }
      }
      if (quiz.is_finished) return NextResponse.json({ success: false, error: 'الاختبار منتهي' }, { status: 403 });
      if (quiz.scheduled_date) {
        const start = cairoWallClockToMs(quiz.scheduled_date, quiz.scheduled_time || '00:00');
        if (start !== null && start > Date.now()) return NextResponse.json({ success: false, error: 'الاختبار لم يبدأ بعد' }, { status: 403 });
      }
      if (quiz.allow_retake !== true) {
        const { count } = await supabaseServer.from('scores').select('id', { count: 'exact', head: true }).eq('quiz_id', quizId).eq('student_id', uid);
        if ((count || 0) > 0) return NextResponse.json({ success: false, error: 'تم تسليم هذا الاختبار من قبل' }, { status: 409 });
      }
      if (quiz.reexam_only_new_since) {
        const { count: oldCount } = await supabaseServer.from('scores').select('id', { count: 'exact', head: true })
          .eq('quiz_id', quizId).eq('student_id', uid).lt('completed_at', quiz.reexam_only_new_since);
        if ((oldCount || 0) > 0) return NextResponse.json({ success: false, error: 'هذا الاختبار متاح فقط للطلاب الذين لم يؤدوه' }, { status: 409 });
      }
    }

    // Official exam with camera check: the pass comes from a server-side face match; without it nothing is saved.
    const faceOk = quiz.require_face === true && !isOwner ? checkFacePass(body?.facePass, uid, `exam:${quizId}`) : null;
    if (faceOk === false) return NextResponse.json({ success: false, code: 'face_required', error: 'التحقق بالوجه مطلوب لتسليم هذا الاختبار' }, { status: 403 });

    // Official exam: fingerprint proofs (flag only). Each proof is the device secret released by the phone after a fingerprint check.
    const proofOk = async (secret: unknown) => {
      if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret)) return false;
      const { data: cred } = await supabaseServer.from('biometric_credentials').select('id')
        .eq('user_id', uid).eq('secret_hash', createHash('sha256').update(secret).digest('hex')).is('revoked_at', null).maybeSingle();
      return !!cred;
    };
    const startOk = quiz.require_bio === true ? await proofOk(body?.bioStartSecret) : false;
    const submitOk = quiz.require_bio === true ? await proofOk(body?.bioSecret) : false;

    // Server-side duration: the clock is the attempt row written when the student opened the quiz,
    // so reloading the page does not reset it. Only enforced when the teacher turned it on.
    let attemptId: string | null = null;
    if (quiz.enforce_duration === true && !isOwner) {
      const minutes = Number(quiz.duration ?? 0);
      const { data: open } = await supabaseServer
        .from('quiz_attempt_starts')
        .select('id, started_at, ends_at')
        .eq('quiz_id', quizId).eq('student_id', uid).is('submitted_at', null)
        .order('started_at', { ascending: false }).limit(1).maybeSingle();
      const row = open as { id: string; started_at: string; ends_at: string | null } | null;
      if (!row) {
        return NextResponse.json({ success: false, error: 'لم تبدأ هذه المحاولة من الخادم — أعد فتح الاختبار' }, { status: 409 });
      }
      attemptId = row.id;
      const deadline = row.ends_at ? Date.parse(row.ends_at) : Date.parse(row.started_at) + minutes * 60_000;
      if (minutes > 0 && Date.now() > deadline) {
        return NextResponse.json({ success: false, error: 'انتهى وقت الاختبار' }, { status: 409 });
      }
    }

    const questions: QuizQuestion[] = Array.isArray(quiz.questions) ? quiz.questions : [];
    if (questions.length === 0) return NextResponse.json({ success: false, error: 'لا توجد أسئلة' }, { status: 400 });

    // Answers are matched by the question's stable id, not by where it sat on
    // screen, so a shuffled attempt grades exactly like an unshuffled one. A
    // legacy payload with positions only still works.
    const mapped = mapAnswersToQuestions(questions, answers);
    if (!mapped.ok) {
      return NextResponse.json(
        { success: false, code: 'quiz_changed', error: 'تغيّرت أسئلة الاختبار — أعد فتح الاختبار ثم أعد المحاولة' },
        { status: 409 },
      );
    }
    const byIdx = mapped.byIndex;

    const userAnswers = await Promise.all(questions.map(async (q, i) => {
      const raw = byIdx.get(i);
      const ans = (typeof raw === 'string' || (raw && typeof raw === 'object')) ? (raw as string | Record<string, string>) : '';
      const isCorrect = await gradeAnswer(q, ans as string | Record<string, string>, {
        strictCompletion: quiz.strict_completion === true,
      });
      return { questionIndex: i, type: q.type, answer: ans, isCorrect };
    }));
    const score = userAnswers.filter((a) => a.isCorrect).length;

    const { data: row, error: insErr } = await supabaseServer.from('scores').insert({
      student_id: uid, teacher_id: quiz.user_id, quiz_id: quizId, quiz_title: quiz.title,
      score, total: questions.length, user_answers: userAnswers,
      ...(faceOk === true ? { face_verified: true } : {}),
      ...(quiz.require_bio === true ? { bio_start_verified: startOk, bio_submit_verified: submitOk } : {}),
    }).select('id').single();
    if (insErr) return NextResponse.json({ success: false, error: 'فشل حفظ الدرجة' }, { status: 500 });

    // The attempt is spent: mark it so the next submit needs a fresh start row.
    if (attemptId) {
      await supabaseServer.from('quiz_attempt_starts')
        .update({ submitted_at: new Date().toISOString() })
        .eq('id', attemptId);
    }

    // Finishing the quiz that belongs to a lesson completes that lesson for the student, when the
    // mark reaches the quiz's own pass threshold. A teacher marking it by hand stays available too.
    if (quiz.lesson_id && quiz.subject_id) {
      // The same rule the gate uses, so passing here and passing there can never disagree.
      if (isPass(score, questions.length, quiz.pass_threshold)) {
        await supabaseServer.from('lesson_progress').upsert({
          student_id: uid,
          lesson_id: quiz.lesson_id,
          subject_id: quiz.subject_id,
          status: 'completed',
          completed_at: new Date().toISOString(),
          last_accessed_at: new Date().toISOString(),
        }, { onConflict: 'student_id,lesson_id' });
      }
    }

    return NextResponse.json({ success: true, score, total: questions.length, userAnswers, scoreId: row?.id });
  } catch (e) {
    console.error('[quizzes/submit]', e);
    return NextResponse.json({ success: false, error: 'خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
