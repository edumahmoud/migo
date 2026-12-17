import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { sanitizeQuestions } from '@/lib/quiz-sanitize';
import { normalizeGateMode } from '@/lib/quiz-gate';
import type { QuizQuestion } from '@/lib/types';
import { generateQuiz, isAiError } from '@/lib/ai';
import type { QuizGenerationOptions, QuizMixCounts } from '@/lib/ai/types';
import { checkRateLimit, getRateLimitHeaders, sanitizeString, safeErrorResponse } from '@/lib/api-security';

/** v136: valid difficulty-mode / content-scope values persisted on quizzes. */
const VALID_DIFFICULTY_MODES = ['easy', 'medium', 'hard', 'very_hard', 'mixed'];
const VALID_CONTENT_SCOPES = ['file_only', 'beyond_file'];

function parseDifficultyMode(raw: unknown): string | null {
  return typeof raw === 'string' && VALID_DIFFICULTY_MODES.includes(raw) ? raw : null;
}

function parseContentScope(raw: unknown): string | null {
  return typeof raw === 'string' && VALID_CONTENT_SCOPES.includes(raw) ? raw : null;
}

/**
 * POST /api/quizzes
 *
 * Create a new quiz.
 * Uses the service role key (bypasses RLS) to guarantee the quiz is saved.
 *
 * Body: { title: string, questions: array, summaryId?: string, subject_id?: string, show_results?: boolean, allow_retake?: boolean,
 *         difficulty_mode?: string, content_scope?: string }   // v136
 */
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const body = await request.json();
    const { title, questions, summaryId, subject_id, show_results, show_review, allow_retake, pass_threshold, lesson_id, unit_id, is_gate, difficulty_mode, content_scope, gate_mode, hide_key_on_retake, enforce_duration, strict_completion, allow_edit_with_attempts, shuffle_questions } = body;

    if (!title || !questions || !Array.isArray(questions)) {
      return NextResponse.json(
        { success: false, error: 'العنوان والأسئلة مطلوبان' },
        { status: 400 }
      );
    }

    const insertData: Record<string, unknown> = {
      user_id: userId,
      title,
      questions,
    };

    if (summaryId) {
      insertData.summary_id = summaryId;
    }

    if (subject_id) {
      insertData.subject_id = subject_id;
    }

    if (show_results !== undefined) {
      insertData.show_results = show_results;
    }

    if (show_review !== undefined) {
      insertData.show_review = show_review;
    }

    if (allow_retake !== undefined) {
      insertData.allow_retake = allow_retake;
    }

    // v63: LMS enhancements — quiz gating fields
    if (pass_threshold !== undefined && pass_threshold !== null) {
      if (
        (typeof pass_threshold !== 'number' || pass_threshold < 0 || pass_threshold > 100)
      ) {
        return NextResponse.json(
          { success: false, error: API_ERRORS.PASS_THRESHOLD_INVALID, code: 'PASS_THRESHOLD_INVALID' },
          { status: 400 }
        );
      }
      insertData.pass_threshold = pass_threshold;
    }
    if (lesson_id !== undefined) {
      insertData.lesson_id = lesson_id || null;
    }
    if (unit_id !== undefined) {
      insertData.unit_id = unit_id || null;
    }
    if (gate_mode !== undefined) insertData.gate_mode = normalizeGateMode(gate_mode);
    if (hide_key_on_retake !== undefined) insertData.hide_key_on_retake = !!hide_key_on_retake;
    if (enforce_duration !== undefined) insertData.enforce_duration = !!enforce_duration;
    if (strict_completion !== undefined) insertData.strict_completion = !!strict_completion;
    if (allow_edit_with_attempts !== undefined) insertData.allow_edit_with_attempts = !!allow_edit_with_attempts;
    if (is_gate !== undefined) {
      insertData.is_gate = !!is_gate;
    }

    // v136: difficulty strategy metadata (informational)
    const diffMode = parseDifficultyMode(difficulty_mode);
    if (diffMode) insertData.difficulty_mode = diffMode;
    const scope = parseContentScope(content_scope);
    if (scope) insertData.content_scope = scope;

    // The shuffle setting belongs to the quiz: it decides the order the student
    // sees, so it is stored rather than kept in the editor's React state.
    if (shuffle_questions !== undefined) insertData.shuffle_questions = shuffle_questions !== false;

    const { data: quiz, error } = await supabaseServer
      .from('quizzes')
      .insert(insertData)
      .select()
      .single();

    if (error) {
      console.error('[Quizzes API] Insert error:', error.message, 'code:', error.code, 'details:', error.details, 'hint:', error.hint);
      // If the error is about a missing column, try inserting without the problematic field
      if (error.code === '42703' || error.message?.includes('does not exist')) {
        // Try again without optional fields that may not exist in the DB yet
        const safeData: Record<string, unknown> = {
          user_id: userId,
          title,
          questions,
        };
        if (summaryId) safeData.summary_id = summaryId;
        if (subject_id) safeData.subject_id = subject_id;
        if (show_results !== undefined) safeData.show_results = show_results;
        if (show_review !== undefined) safeData.show_review = show_review;
        if (allow_retake !== undefined) safeData.allow_retake = allow_retake;

        const { data: retryQuiz, error: retryError } = await supabaseServer
          .from('quizzes')
          .insert(safeData)
          .select()
          .single();

        if (retryError) {
          console.error('[Quizzes API] Retry insert also failed:', retryError.message);
          return NextResponse.json(
            { success: false, error: 'فشل حفظ الاختبار' },
            { status: 500 }
          );
        }

        return NextResponse.json({
          success: true,
          data: retryQuiz,
        });
      }
      return NextResponse.json(
        { success: false, error: 'فشل حفظ الاختبار' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      data: quiz,
    });
  } catch (error) {
    console.error('[Quizzes API] Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/quizzes
 *
 * Two modes:
 * 1. Partial update: { quizId: string, updates: object } — updates specific fields on the quiz
 * 2. Re-generate: { quizId: string } OR { summaryId: string } — deletes old quiz and creates a new one from the summary content
 */
export async function PUT(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    // Rate limiting
    const rateLimit = checkRateLimit(request, authResult.user.id);
    const rateLimitHeaders = getRateLimitHeaders(rateLimit.remaining, rateLimit.retryAfterMs);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'طلبات كثيرة جداً. يرجى المحاولة لاحقاً' },
        { status: 429, headers: rateLimitHeaders }
      );
    }

    const body = await request.json();
    const { quizId, summaryId, updates } = body;

    // Preserve settings from the original quiz for re-generation
    let preservedSettings: Record<string, unknown> = {};

    // ─── Mode 0: Reactivate a finished quiz with a new start time ───
    if (quizId && body.reactivate && typeof body.reactivate === 'object') {
      const { date, time, resetAttempts, onlyNew } = body.reactivate as { date?: string; time?: string; resetAttempts?: boolean; onlyNew?: boolean };
      if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof time !== 'string' || !/^\d{2}:\d{2}$/.test(time)) {
        return NextResponse.json({ success: false, error: 'تاريخ أو وقت غير صالح' }, { status: 400 });
      }
      // The schedule is Egypt wall-clock time. Convert to a real instant to check it is in the future.
      const [yy, mo, dd] = date.split('-').map(Number);
      const [hh, mi] = time.split(':').map(Number);
      const guess = Date.UTC(yy, mo - 1, dd, hh, mi);
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(guess));
      const g = (t: string) => Number(parts.find((x) => x.type === t)?.value);
      const offsetMs = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - guess;
      const startMs = guess - offsetMs;
      if (!(startMs > Date.now())) {
        return NextResponse.json({ success: false, error: 'يجب أن يكون الموعد الجديد في المستقبل' }, { status: 400 });
      }

      const { data: rq, error: rqErr } = await supabaseServer
        .from('quizzes').select('id, user_id, title, subject_id, allow_retake').eq('id', quizId).single();
      if (rqErr || !rq) return NextResponse.json({ success: false, error: 'الاختبار غير موجود' }, { status: 404 });
      if (rq.user_id !== authResult.user.id) {
        return NextResponse.json({ success: false, error: 'غير مصرح بتعديل هذا الاختبار' }, { status: 403 });
      }

      if (resetAttempts === true) {
        const { error: delErr } = await supabaseServer.from('scores').delete().eq('quiz_id', quizId);
        if (delErr) return NextResponse.json({ success: false, error: 'فشل تصفير المحاولات' }, { status: 500 });
      }

      // A DB trigger clears the reminder/start markers because the schedule changes.
      const { data: reQuiz, error: reErr } = await supabaseServer
        .from('quizzes')
        .update({ is_finished: false, scheduled_date: date, scheduled_time: time, reexam_only_new_since: (resetAttempts !== true && onlyNew === true) ? new Date().toISOString() : null })
        .eq('id', quizId).select().single();
      if (reErr) return NextResponse.json({ success: false, error: 'فشل إعادة تفعيل الاختبار' }, { status: 500 });

      // Notify only students who can take it again: everyone after a reset or when retake is on, otherwise those who never took it.
      try {
        const { getStudentIds, insertNotificationsAndPush } = await import('@/lib/notifications-service');
        let ids = await getStudentIds(rq.subject_id);
        if (resetAttempts !== true && (rq.allow_retake !== true || onlyNew === true)) {
          const { data: taken } = await supabaseServer.from('scores').select('student_id').eq('quiz_id', quizId);
          const done = new Set((taken || []).map((r: { student_id: string }) => r.student_id));
          ids = ids.filter((id) => !done.has(id));
        }
        if (ids.length > 0) {
          await insertNotificationsAndPush(
            ids, 'quiz', 'تمت إعادة فتح الاختبار',
            `اختبار "${rq.title || ''}" سيبدأ يوم ${date} الساعة ${time}`,
            `quiz:${rq.subject_id}:${quizId}`,
          );
        }
      } catch (e) { console.error('[Quizzes API] reactivate notify failed', e); }

      return NextResponse.json({ success: true, data: reQuiz }, { headers: rateLimitHeaders });
    }

    // ─── Mode 1: Partial update ───
    if (quizId && updates && typeof updates === 'object') {
      // Verify ownership
      const { data: existingQuiz, error: fetchError } = await supabaseServer
        .from('quizzes')
        .select('id, user_id, show_results, show_review, subject_id, title')
        .eq('id', quizId)
        .single();

      if (fetchError || !existingQuiz) {
        return NextResponse.json(
          { success: false, error: 'الاختبار غير موجود' },
          { status: 404 }
        );
      }

      if (existingQuiz.user_id !== authResult.user.id) {
        return NextResponse.json(
          { success: false, error: 'غير مصرح بتعديل هذا الاختبار' },
          { status: 403 }
        );
      }

      // Editing the questions after somebody took the quiz rewrites what their stored answers mean,
      // so it waits for the teacher to say yes on this quiz. Turning that switch on is itself an
      // allowed update, so the same request may carry both.
      const changesQuestions = body.updates && typeof body.updates === 'object' && 'questions' in (body.updates as Record<string, unknown>);
      const allowsIt = (body.updates as Record<string, unknown> | undefined)?.allow_edit_with_attempts === true;
      if (changesQuestions && !allowsIt) {
        const quizAllows = (existingQuiz as { allow_edit_with_attempts?: boolean }).allow_edit_with_attempts === true;
        if (!quizAllows) {
          const { count } = await supabaseServer
            .from('scores').select('id', { count: 'exact', head: true }).eq('quiz_id', quizId);
          if ((count || 0) > 0) {
            return NextResponse.json(
              {
                success: false,
                error: 'هذا الاختبار أدّاه طلاب بالفعل. عدّل الأسئلة فقط بعد السماح الصريح بذلك.',
                code: 'quiz_has_attempts',
                attempts: count,
              },
              { status: 409 },
            );
          }
        }
      }

      // Build the update payload from allowed fields
      if (updates && typeof updates === 'object' && (updates as Record<string, unknown>).pass_threshold === null) {
        delete (updates as Record<string, unknown>).pass_threshold;
      }
      const allowedFields = ['allow_retake', 'show_results', 'show_review', 'duration', 'is_finished', 'title', 'pass_threshold', 'lesson_id', 'unit_id', 'is_gate', 'difficulty_mode', 'content_scope', 'questions_per_page', 'require_bio', 'require_face', 'gate_mode', 'hide_key_on_retake', 'enforce_duration', 'strict_completion', 'allow_edit_with_attempts', 'shuffle_questions'];
      const updateData: Record<string, unknown> = {};
      for (const field of allowedFields) {
        if (field in updates) {
          // v63: validate pass_threshold
          if (field === 'pass_threshold' && updates[field] !== null) {
            if (typeof updates[field] !== 'number' || updates[field] < 0 || updates[field] > 100) {
              return NextResponse.json(
                { success: false, error: API_ERRORS.PASS_THRESHOLD_NULLABLE_INVALID, code: 'PASS_THRESHOLD_NULLABLE_INVALID' },
                { status: 400 }
              );
            }
          }
          // v136: validate enum fields
          if (field === 'difficulty_mode' && updates[field] !== null && !parseDifficultyMode(updates[field])) {
            return NextResponse.json(
              { success: false, error: 'difficulty_mode غير صالح' },
              { status: 400 }
            );
          }
          if (field === 'content_scope' && updates[field] !== null && !parseContentScope(updates[field])) {
            return NextResponse.json(
              { success: false, error: 'content_scope غير صالح' },
              { status: 400 }
            );
          }
          updateData[field] = updates[field];
        }
      }

      if (Object.keys(updateData).length === 0) {
        return NextResponse.json(
          { success: false, error: 'لا توجد حقول للتحديث' },
          { status: 400 }
        );
      }

      const { data: updatedQuiz, error: updateError } = await supabaseServer
        .from('quizzes')
        .update(updateData)
        .eq('id', quizId)
        .select()
        .single();

      if (updateError) {
        console.error('[Quizzes API] Update error:', updateError.message);
        return NextResponse.json(
          { success: false, error: 'فشل تحديث الاختبار' },
          { status: 500 }
        );
      }

      // Results/review released (show_results or show_review false -> true): tell only the students who took this quiz.
      if ((existingQuiz.show_results === false && updateData.show_results === true) || (existingQuiz.show_review === false && updateData.show_review === true)) {
        try {
          const { data: taken } = await supabaseServer.from('scores').select('student_id').eq('quiz_id', quizId);
          const ids = [...new Set((taken || []).map((r: { student_id: string }) => r.student_id))];
          if (ids.length > 0) {
            const { insertNotificationsAndPush } = await import('@/lib/notifications-service');
            await insertNotificationsAndPush(
              ids, 'quiz', 'تم إظهار نتيجة الاختبار',
              `نتيجة اختبار "${existingQuiz.title || ''}" ومراجعة إجاباتك متاحة الآن`,
              `quiz:${existingQuiz.subject_id}:${quizId}`,
            );
          }
        } catch (e) { console.error('[Quizzes API] release notify failed', e); }
      }

      return NextResponse.json({
        success: true,
        data: updatedQuiz,
      }, { headers: rateLimitHeaders });
    }

    // ─── Mode 2: Re-generate ───
    let targetSummaryId = summaryId;
    let quizTitle = '';
    let originalContent = '';

    if (quizId) {
      // Find the quiz and its linked summary
      const { data: existingQuiz, error: quizError } = await supabaseServer
        .from('quizzes')
        .select('id, user_id, summary_id, title')
        .eq('id', quizId)
        .single();

      if (quizError || !existingQuiz) {
        return NextResponse.json(
          { success: false, error: 'الاختبار غير موجود' },
          { status: 404 }
        );
      }

      if (existingQuiz.user_id !== authResult.user.id) {
        return NextResponse.json(
          { success: false, error: 'غير مصرح بتعديل هذا الاختبار' },
          { status: 403 }
        );
      }

      targetSummaryId = existingQuiz.summary_id;
      quizTitle = existingQuiz.title;

      // Preserve the quiz settings for the re-generated quiz
      const { data: fullQuiz } = await supabaseServer
        .from('quizzes')
        .select('allow_retake, show_results, show_review, duration, subject_id, is_finished, pass_threshold, lesson_id, unit_id, is_gate, gate_mode, hide_key_on_retake, enforce_duration, strict_completion, allow_edit_with_attempts, difficulty_mode, content_scope, questions')
        .eq('id', quizId)
        .single();

      if (fullQuiz) {
        preservedSettings = fullQuiz;
      }

      // Delete the old quiz
      const { error: deleteError } = await supabaseServer
        .from('quizzes')
        .delete()
        .eq('id', quizId);

      if (deleteError) {
        console.error('[Quizzes API] Delete old quiz error:', deleteError.message);
      }
    }

    if (!targetSummaryId) {
      return NextResponse.json(
        { success: false, error: 'يجب تحديد الاختبار أو الملخص المرتبط' },
        { status: 400 }
      );
    }

    // Get the summary content
    const { data: summary, error: summaryError } = await supabaseServer
      .from('summaries')
      .select('id, user_id, original_content, summary_content, title')
      .eq('id', targetSummaryId)
      .single();

    if (summaryError || !summary) {
      return NextResponse.json(
        { success: false, error: 'الملخص المرتبط غير موجود' },
        { status: 404 }
      );
    }

    // Use original content for quiz generation (better than summary)
    originalContent = sanitizeString(summary.original_content || summary.summary_content, 50000);
    if (!originalContent || originalContent.length === 0) {
      return NextResponse.json(
        { success: false, error: 'محتوى الملخص فارغ، لا يمكن إنشاء اختبار' },
        { status: 400 }
      );
    }

    if (!quizTitle) {
      quizTitle = `اختبار: ${summary.title}`;
    }

    // Generate new quiz
    console.log('[Quizzes API] Re-generating quiz for summary:', targetSummaryId);
    // Fetch user name for personalized AI prompts
    let regenStudentName: string | undefined;
    try {
      const { data: profile } = await supabaseServer
        .from('users')
        .select('name')
        .eq('id', authResult.user.id)
        .single();
      regenStudentName = profile?.name || undefined;
    } catch {
      // Name lookup failed — will use default
    }

    // v136: regenerate with the SAME difficulty strategy the quiz was created with.
    // For 'mixed', the per-level counts are derived from the original questions' tags.
    // v136-fix: derive the per-TYPE counts from the original questions too, so
    // regeneration preserves the original type distribution instead of falling
    // back to the 2/2/2/2 defaults (which silently changed the quiz's shape).
    let regenQuestionTypes: { mcq?: number; boolean?: number; completion?: number; matching?: number } | undefined;
    {
      const origQuestions = Array.isArray(preservedSettings.questions) ? preservedSettings.questions : [];
      const typeCounts = { mcq: 0, boolean: 0, completion: 0, matching: 0 };
      for (const q of origQuestions) {
        const t = (q as { type?: string }).type;
        if (t === 'mcq' || t === 'boolean' || t === 'completion' || t === 'matching') typeCounts[t]++;
      }
      if (typeCounts.mcq + typeCounts.boolean + typeCounts.completion + typeCounts.matching > 0) {
        regenQuestionTypes = typeCounts;
      }
    }
    const regenOptions: QuizGenerationOptions | undefined = (() => {
      const mode = parseDifficultyMode(preservedSettings.difficulty_mode);
      const scope = parseContentScope(preservedSettings.content_scope);
      if (!mode && !scope) return undefined;
      let mixCounts: QuizMixCounts | undefined;
      if (mode === 'mixed') {
        const origQuestions = Array.isArray(preservedSettings.questions) ? preservedSettings.questions : [];
        const counts = { easy: 0, medium: 0, hard: 0, very_hard: 0 };
        for (const q of origQuestions) {
          const d = (q as { difficulty?: string }).difficulty;
          if (d === 'easy' || d === 'medium' || d === 'hard' || d === 'very_hard') counts[d]++;
        }
        if (counts.easy + counts.medium + counts.hard + counts.very_hard > 0) {
          mixCounts = counts;
        }
      }
      return {
        difficulty: (mode || undefined) as QuizGenerationOptions['difficulty'],
        contentScope: (scope || undefined) as QuizGenerationOptions['contentScope'],
        mixCounts,
      };
    })();

    // The AI layer manages a global timeout budget (45s) across the entire fallback chain.
    // No duplicate route-level timeout — the provider-manager handles it internally.
    const questions = await generateQuiz(originalContent, regenQuestionTypes, regenStudentName, regenOptions);

    // Save the new quiz (preserving settings from the original)
    const newQuizData: Record<string, unknown> = {
      user_id: authResult.user.id,
      title: quizTitle,
      questions,
      summary_id: targetSummaryId,
      // Preserve settings from the original quiz
      allow_retake: preservedSettings.allow_retake ?? false,
      show_results: preservedSettings.show_results ?? true,
      show_review: preservedSettings.show_review ?? true,
      // v63: preserve LMS gating fields
      pass_threshold: preservedSettings.pass_threshold ?? null,
      is_gate: preservedSettings.is_gate ?? false,
      // v136: preserve difficulty strategy metadata
      difficulty_mode: preservedSettings.difficulty_mode ?? null,
      content_scope: preservedSettings.content_scope ?? null,
      shuffle_questions: preservedSettings.shuffle_questions ?? true,
    };

    if (preservedSettings.duration !== undefined && preservedSettings.duration !== null) {
      newQuizData.duration = preservedSettings.duration;
    }

    // v63: preserve lesson_id and unit_id if set
    if (preservedSettings.lesson_id) {
      newQuizData.lesson_id = preservedSettings.lesson_id;
    }
    if (preservedSettings.unit_id) {
      newQuizData.unit_id = preservedSettings.unit_id;
    }

    // Summary quizzes are independent from courses — do NOT preserve subject_id

    const { data: newQuiz, error: insertError } = await supabaseServer
      .from('quizzes')
      .insert(newQuizData)
      .select()
      .single();

    if (insertError) {
      console.error('[Quizzes API] Insert error:', insertError.message);
      return NextResponse.json(
        { success: false, error: 'فشل حفظ الاختبار الجديد' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      data: newQuiz,
    }, { headers: rateLimitHeaders });
  } catch (error: unknown) {
    console.error('[Quizzes API] PUT error:', error);

    // ─── Handle AiProviderError (structured errors from our AI service) ───
    if (isAiError(error)) {
      const statusMap: Record<string, number> = {
        'RATE_LIMIT': 429,
        'AUTH_ERROR': 503,
        'TIMEOUT': 504,
        'NOT_CONFIGURED': 503,
        'MODEL_ERROR': 503,
        'CONNECTION_ERROR': 504,
        'EMPTY_RESPONSE': 502,
        'UNKNOWN': 500,
      };
      const status = statusMap[error.code] || 500;
      console.error('[Quizzes API] AiProviderError:', error.code, error.provider, error.userMessage);
      return NextResponse.json(
        { success: false, error: error.userMessage },
        { status }
      );
    }

    const errMsg = error instanceof Error ? error.message : String(error);
    console.error('[Quizzes API] Unhandled error:', errMsg);
    return safeErrorResponse('حدث خطأ أثناء إعادة إنشاء الاختبار');
  }
}

/**
 * GET /api/quizzes
 *
 * Fetch quizzes for the authenticated user (own + teacher-linked).
 * Uses the service role key (bypasses RLS) to guarantee data access.
 *
 * Query params:
 *   - summaryId (optional): fetch quizzes for a specific summary
 */
export async function GET(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;
    const { searchParams } = new URL(request.url);
    const summaryIdFilter = searchParams.get('summaryId');

    // If filtering by summaryId, just fetch that specific quiz
    if (summaryIdFilter) {
      const { data: summaryQuizzes, error: sqError } = await supabaseServer
        .from('quizzes')
        .select('*')
        .eq('summary_id', summaryIdFilter)
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (sqError) {
        console.error('[Quizzes API] Fetch by summary error:', sqError.message);
        return NextResponse.json(
          { success: false, error: 'فشل تحميل الاختبارات' },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        data: summaryQuizzes || [],
      });
    }

    // Fetch own quizzes
    const { data: ownQuizzes, error: ownError } = await supabaseServer
      .from('quizzes')
      .select('*')
      .eq('user_id', userId)
      .order('created_at', { ascending: false });

    if (ownError) {
      console.error('[Quizzes API] Fetch own error:', ownError.message);
    }

    // Fetch teacher-linked quizzes
    const { data: links } = await supabaseServer
      .from('teacher_student_links')
      .select('teacher_id, status')
      .eq('student_id', userId);

    let teacherIds: string[] = [];
    if (links && links.length > 0) {
      const hasStatus = 'status' in links[0];
      if (hasStatus) {
        teacherIds = links.filter((l) => l.status === 'approved').map((l) => l.teacher_id);
      } else {
        teacherIds = links.map((l) => l.teacher_id);
      }
    }

    let teacherQuizzes: unknown[] = [];
    if (teacherIds.length > 0) {
      const { data: tQuizzes } = await supabaseServer
        .from('quizzes')
        .select('*')
        .in('user_id', teacherIds)
        .order('created_at', { ascending: false });

      // Teacher quizzes go to the student without the answer key (see /api/quizzes/take).
      teacherQuizzes = (tQuizzes || []).map((q: { questions?: unknown }) => ({ ...q, questions: Array.isArray(q.questions) ? sanitizeQuestions(q.questions as QuizQuestion[]) : q.questions }));
    }

    // Merge and deduplicate
    const allQuizzes = [...(ownQuizzes || []), ...teacherQuizzes];
    const uniqueMap = new Map<string, unknown>();
    allQuizzes.forEach((q: Record<string, unknown>) => uniqueMap.set(q.id as string, q));

    return NextResponse.json({
      success: true,
      data: Array.from(uniqueMap.values()),
    });
  } catch (error) {
    console.error('[Quizzes API] Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/quizzes
 *
 * Delete a quiz by ID.
 *
 * Body: { quizId: string }
 */
export async function DELETE(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const body = await request.json();
    const { quizId, deleteResults } = body;

    if (!quizId) {
      return NextResponse.json(
        { success: false, error: 'معرف الاختبار مطلوب' },
        { status: 400 }
      );
    }

    // Verify ownership
    const { data: quiz, error: fetchError } = await supabaseServer
      .from('quizzes')
      .select('user_id')
      .eq('id', quizId)
      .single();

    if (fetchError || !quiz) {
      return NextResponse.json(
        { success: false, error: 'الاختبار غير موجود' },
        { status: 404 }
      );
    }

    if (quiz.user_id !== authResult.user.id) {
      return NextResponse.json(
        { success: false, error: 'غير مصرح بحذف هذا الاختبار' },
        { status: 403 }
      );
    }

    // Results are the student's history. The caller says which it wants, and the default keeps them:
    // the score rows hold the quiz title themselves, so they stay readable after the quiz is gone.
    const eraseResults = deleteResults === 'erase';
    if (eraseResults) {
      const { error: scoresError } = await supabaseServer.from('scores').delete().eq('quiz_id', quizId);
      if (scoresError) {
        return NextResponse.json({ success: false, error: 'تعذّر حذف النتائج' }, { status: 500 });
      }
    } else {
      // Keep them, and detach them from the quiz that no longer exists.
      await supabaseServer.from('scores').update({ quiz_id: null }).eq('quiz_id', quizId);
    }

    const { error: deleteError } = await supabaseServer
      .from('quizzes')
      .delete()
      .eq('id', quizId);

    if (deleteError) {
      console.error('[Quizzes API] Delete error:', deleteError.message);
      return NextResponse.json(
        { success: false, error: 'فشل حذف الاختبار' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'تم حذف الاختبار بنجاح',
    });
  } catch (error) {
    console.error('[Quizzes API] Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as PATCH, apiNotFound as OPTIONS };
