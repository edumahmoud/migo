import { createHash } from 'crypto';
import type { QuizQuestion } from './types';

/**
 * A stable identity for a quiz question.
 *
 * Questions live as a jsonb array on the quiz row and have never carried an id,
 * so position was the only identity they had — which is why grading used to key
 * answers by array index. The id is derived from the stored position and the
 * question's own text, so /take and /submit compute the same value for the same
 * stored question without persisting anything, and existing quizzes get ids for
 * free.
 *
 * The index is part of the basis so two identical questions in one quiz still get
 * distinct ids.
 */
export function questionIdAt(question: QuizQuestion, index: number): string {
  const basis = `${index}\u0000${question?.type ?? ''}\u0000${question?.question ?? ''}`;
  return createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

/** The questions as the client receives them: each one tagged with its id. */
export function withQuestionIds<T extends QuizQuestion>(questions: T[]): Array<T & { id: string }> {
  return questions.map((q, i) => ({ ...q, id: questionIdAt(q, i) }));
}
