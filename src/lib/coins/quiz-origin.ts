import { supabaseServer } from '@/lib/supabase-server';
import { getUserRole } from '@/lib/auth-helpers';
import { classifyQuiz, mayUseFreePath, type QuizKind } from './provenance';

/**
 * Resolve, from the database, whether a grading/explanation call belongs to a course exam.
 *
 * The client supplies only a quiz id; everything else is read here.
 *
 * The default for "cannot tell" is METERED, not free: an endpoint that answers any unlabelled
 * request for free is an open AI proxy. The one exception is a deliberate transition switch,
 * COINS_LEGACY_FREE_UNKNOWN, for the window where older clients still send no quiz id — it is off
 * by default and must be turned off once every client sends one.
 *
 * What must never happen either way is refusing an authorised course exam because of a database
 * hiccup: a failed lookup answers 503 (retry), which neither grants free AI nor ends the exam.
 */
export type OriginVerdict =
  | { outcome: 'exempt'; kind: QuizKind }        // do not touch the wallet
  | { outcome: 'metered'; kind: QuizKind }       // charge
  | { outcome: 'forbidden'; kind: QuizKind }     // not the caller's quiz
  | { outcome: 'retry'; kind: QuizKind };        // could not decide — ask again, do not guess

export async function resolveQuizOrigin(input: {
  quizId: string | null;
  callerId: string;
  question: string;
}): Promise<OriginVerdict> {
  const legacyFree = process.env.COINS_LEGACY_FREE_UNKNOWN === 'true';

  if (!input.quizId) {
    return legacyFree ? { outcome: 'exempt', kind: 'unknown' } : { outcome: 'metered', kind: 'unknown' };
  }

  const { data: quizRow, error } = await supabaseServer
    .from('quizzes')
    .select('id, user_id, subject_id, summary_id, questions')
    .eq('id', input.quizId)
    .maybeSingle();

  if (error) return { outcome: 'retry', kind: 'unknown' };

  const quiz = quizRow as { id: string; user_id: string | null; subject_id: string | null; summary_id: string | null; questions: unknown } | null;
  if (!quiz) return legacyFree ? { outcome: 'exempt', kind: 'unknown' } : { outcome: 'metered', kind: 'unknown' };

  const kind = classifyQuiz(quiz);
  const role = (await getUserRole(input.callerId)) ?? 'student';

  if (kind === 'course_exam') {
    let enrolledSubjectIds: string[] = [];
    let taughtSubjectIds: string[] = [];
    if (quiz.subject_id) {
      const [enrolled, taught] = await Promise.all([
        supabaseServer.from('subject_students').select('subject_id').eq('student_id', input.callerId).eq('subject_id', quiz.subject_id),
        supabaseServer.from('subjects').select('id').eq('id', quiz.subject_id).eq('teacher_id', input.callerId),
      ]);
      enrolledSubjectIds = ((enrolled.data ?? []) as Array<{ subject_id: string }>).map((r) => r.subject_id);
      taughtSubjectIds = ((taught.data ?? []) as Array<{ id: string }>).map((r) => r.id);
    }
    const allowed = mayUseFreePath({ callerId: input.callerId, role, quiz, enrolledSubjectIds, taughtSubjectIds });
    return allowed ? { outcome: 'exempt', kind } : { outcome: 'forbidden', kind };
  }

  if (kind === 'study_quiz') {
    // Ownership is the authorisation; the question text is not a security boundary, so a
    // formatting difference must not lock a student out of their own quiz.
    return quiz.user_id === input.callerId ? { outcome: 'metered', kind } : { outcome: 'forbidden', kind };
  }

  return legacyFree ? { outcome: 'exempt', kind } : { outcome: 'metered', kind };
}
