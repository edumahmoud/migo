import { supabaseServer } from '@/lib/supabase-server';
import { getUserRole } from '@/lib/auth-helpers';
import { classifyQuiz, mayUseFreePath, quizHasQuestion, type QuizKind } from './provenance';

/**
 * Resolve, from the database, whether a grading/explanation call belongs to a course exam.
 * The client only supplies a quiz id; everything else is read here, so a caller cannot claim
 * the exemption. A missing or unplaceable id is treated as free — never block a course exam.
 */
export interface OriginDecision {
  kind: QuizKind;
  /** true → do not touch the wallet. */
  exempt: boolean;
  /** false → refuse: the caller has no business on this quiz. */
  allowed: boolean;
}

export async function resolveQuizOrigin(input: {
  quizId: string | null;
  callerId: string;
  question: string;
}): Promise<OriginDecision> {
  if (!input.quizId) return { kind: 'unknown', exempt: true, allowed: true };

  const { data: quizRow } = await supabaseServer
    .from('quizzes')
    .select('id, user_id, subject_id, summary_id, questions')
    .eq('id', input.quizId)
    .maybeSingle();

  const quiz = quizRow as { id: string; user_id: string | null; subject_id: string | null; summary_id: string | null; questions: unknown } | null;
  const kind = classifyQuiz(quiz);
  if (!quiz || kind === 'unknown') return { kind: 'unknown', exempt: true, allowed: true };

  const role = (await getUserRole(input.callerId)) ?? 'student';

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
  if (kind === 'course_exam') {
    // A course exam is free for the people in that course — and it is free even when the
    // question text cannot be matched, because refusing to grade is worse than a free call.
    return { kind, exempt: true, allowed };
  }
  // Study quiz: metered, and only for the student who owns it.
  const owns = quiz.user_id === input.callerId;
  return { kind, exempt: false, allowed: owns && quizHasQuestion(quiz.questions, input.question) };
}
