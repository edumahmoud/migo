/**
 * Which AI grading call is a course exam, decided from data the server reads itself.
 *
 * The client cannot be trusted to say "this is a course exam": it would simply always say so.
 * The quizzes table already separates the two kinds:
 *   - a study quiz made from a summary carries summary_id and no subject (student-dashboard insert)
 *   - a course exam carries subject_id (and often lesson_id/unit_id, is_gate, require_face…)
 * So the rule is: summary_id set → study quiz (metered); summary_id null and subject_id set →
 * course exam (free, and the wallet is never consulted). Anything we cannot place is treated as
 * free, because blocking a course exam on a balance is the one failure this design forbids.
 */

export type QuizKind = 'study_quiz' | 'course_exam' | 'unknown';

export interface QuizOriginRow {
  id: string;
  user_id: string | null;
  subject_id: string | null;
  summary_id: string | null;
  questions: unknown;
}

export function classifyQuiz(row: Pick<QuizOriginRow, 'subject_id' | 'summary_id'> | null): QuizKind {
  if (!row) return 'unknown';
  if (row.summary_id) return 'study_quiz';
  if (row.subject_id) return 'course_exam';
  return 'unknown';
}

/** The question must actually belong to that quiz, otherwise the id proves nothing. */
export function quizHasQuestion(questions: unknown, questionText: string): boolean {
  const wanted = normalize(questionText);
  if (!wanted) return false;
  const list = Array.isArray(questions) ? questions : [];
  return list.some((q) => {
    const text = typeof q === 'string' ? q : (q as { question?: unknown })?.question;
    return typeof text === 'string' && normalize(text) === wanted;
  });
}

function normalize(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export interface AccessInput {
  callerId: string;
  role: string;
  quiz: QuizOriginRow;
  enrolledSubjectIds: string[];
  taughtSubjectIds: string[];
}

/**
 * Access for a free (exempt) call: the teacher who owns the course, an enrolled student, an admin,
 * or the owner of a study quiz. Without this the free endpoint would be an open AI proxy.
 */
export function mayUseFreePath(input: AccessInput): boolean {
  const { callerId, role, quiz, enrolledSubjectIds, taughtSubjectIds } = input;
  if (role === 'admin' || role === 'superadmin') return true;
  if (quiz.user_id && quiz.user_id === callerId) return true;
  if (quiz.subject_id && (enrolledSubjectIds.includes(quiz.subject_id) || taughtSubjectIds.includes(quiz.subject_id))) {
    return true;
  }
  return false;
}
