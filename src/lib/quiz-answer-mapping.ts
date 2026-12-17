import type { QuizQuestion } from './types';
import { questionIdAt } from './quiz-question-id';

/**
 * Turns what the client sent into answers keyed by the stored question position.
 *
 * A student's quiz may be shown in a shuffled order, so the client identifies a
 * question by its id, never by where it appeared on screen. Grading still runs
 * over the stored array, which is what keeps a shuffled attempt identical to an
 * unshuffled one.
 *
 * An answer carrying an id the quiz no longer has (the teacher edited the quiz
 * mid-attempt) is a clean failure: grading it against some other question would
 * be worse than refusing the submission.
 */
export type SubmittedAnswer = {
  questionId?: unknown;
  questionIndex?: unknown;
  answer?: unknown;
};

export type MappedAnswers =
  | { ok: true; byIndex: Map<number, unknown> }
  | { ok: false; reason: 'unknown_question_id' | 'duplicate_question_id' | 'index_out_of_range' };

export function mapAnswersToQuestions(
  questions: QuizQuestion[],
  answers: SubmittedAnswer[],
): MappedAnswers {
  const byIndex = new Map<number, unknown>();
  if (!Array.isArray(answers) || answers.length === 0) return { ok: true, byIndex };

  const idToIndex = new Map<string, number>();
  questions.forEach((q, i) => idToIndex.set(questionIdAt(q, i), i));

  const usesIds = answers.some((a) => typeof a?.questionId === 'string' && a.questionId.length > 0);

  if (usesIds) {
    for (const a of answers) {
      const id = typeof a?.questionId === 'string' ? a.questionId : '';
      const index = id ? idToIndex.get(id) : undefined;
      if (index === undefined) return { ok: false, reason: 'unknown_question_id' };
      if (byIndex.has(index)) return { ok: false, reason: 'duplicate_question_id' };
      byIndex.set(index, a.answer);
    }
    return { ok: true, byIndex };
  }

  // Legacy payload: no ids at all, so the position the client sent is the only
  // thing to go on. Still bounded to the quiz that exists now.
  for (const a of answers) {
    const index = Number(a?.questionIndex);
    if (!Number.isInteger(index) || index < 0 || index >= questions.length) {
      return { ok: false, reason: 'index_out_of_range' };
    }
    if (byIndex.has(index)) return { ok: false, reason: 'duplicate_question_id' };
    byIndex.set(index, a.answer);
  }
  return { ok: true, byIndex };
}
