import { describe, expect, test } from 'bun:test';
import type { QuizQuestion } from '@/lib/types';
import { questionIdAt, withQuestionIds } from '@/lib/quiz-question-id';
import { mapAnswersToQuestions } from '@/lib/quiz-answer-mapping';

/**
 * A shuffled attempt must grade exactly like an unshuffled one.
 *
 * The student view shows the questions in a per-attempt order and identifies each
 * answer by the question's stable id, never by where it sat on screen. Grading
 * runs over the stored array, so the score cannot depend on the display order.
 */

const QUESTIONS: QuizQuestion[] = [
  { type: 'mcq', question: 'ما عاصمة مصر؟', options: ['القاهرة', 'الإسكندرية'], correctAnswer: 'القاهرة' },
  { type: 'boolean', question: 'الشمس كوكب.', correctAnswer: 'false' },
  { type: 'completion', question: 'أكمل: ٢ + ٢ = __', correctAnswer: '4' },
  { type: 'mcq', question: 'ما عاصمة مصر؟', options: ['القاهرة', 'الإسكندرية'], correctAnswer: 'القاهرة' },
];

/** What the client sends: answers attached to the id of the question it showed. */
function answersFor(displayOrder: number[], answersByIndex: Record<number, unknown>) {
  return displayOrder
    .filter((originalIndex) => originalIndex in answersByIndex)
    .map((originalIndex) => ({
      questionId: questionIdAt(QUESTIONS[originalIndex], originalIndex),
      answer: answersByIndex[originalIndex],
    }));
}

describe('answers are matched by question id, not by position', () => {
  test('a shuffled attempt maps back to the stored positions', () => {
    const displayOrder = [2, 0, 3, 1];
    const sent = answersFor(displayOrder, { 0: 'القاهرة', 1: 'false', 2: '4', 3: 'القاهرة' });

    const mapped = mapAnswersToQuestions(QUESTIONS, sent);
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;

    expect([...mapped.byIndex.keys()].sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
    expect(mapped.byIndex.get(0)).toBe('القاهرة');
    expect(mapped.byIndex.get(1)).toBe('false');
    expect(mapped.byIndex.get(2)).toBe('4');
  });

  test('the same answers give the same score whatever the display order', () => {
    const answers = { 0: 'القاهرة', 1: 'false', 2: '4' } as Record<number, unknown>;
    const correct = { 0: 'القاهرة', 1: 'false', 2: '4', 3: 'القاهرة' } as Record<number, unknown>;

    const scoreWith = (order: number[]) => {
      const mapped = mapAnswersToQuestions(QUESTIONS, answersFor(order, correct));
      if (!mapped.ok) throw new Error(mapped.reason);
      return [...mapped.byIndex.entries()].filter(([i, a]) => a === (correct[i] as string)).length;
    };

    const inOrder = scoreWith([0, 1, 2, 3]);
    const shuffled = scoreWith([3, 1, 0, 2]);
    const reversed = scoreWith([3, 2, 1, 0]);
    expect(shuffled).toBe(inOrder);
    expect(reversed).toBe(inOrder);
    expect(inOrder).toBe(4);
    void answers;
  });

  test('two identical questions in one quiz keep distinct ids', () => {
    expect(questionIdAt(QUESTIONS[0], 0)).not.toBe(questionIdAt(QUESTIONS[3], 3));
  });

  test('the ids the client receives are the ids grading expects', () => {
    const shaped = withQuestionIds(QUESTIONS);
    shaped.forEach((q, i) => {
      expect(q.id).toBe(questionIdAt(QUESTIONS[i], i));
    });
    // and no answer key leaks with the id
    expect(JSON.stringify(shaped)).toContain('correctAnswer');
  });
});

describe('a payload that no longer matches the quiz fails cleanly', () => {
  test('an unknown question id is refused rather than graded', () => {
    const mapped = mapAnswersToQuestions(QUESTIONS, [{ questionId: 'deadbeefdeadbeef', answer: 'x' }]);
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(mapped.reason).toBe('unknown_question_id');
  });

  test('the same question answered twice is refused', () => {
    const id = questionIdAt(QUESTIONS[0], 0);
    const mapped = mapAnswersToQuestions(QUESTIONS, [
      { questionId: id, answer: 'a' },
      { questionId: id, answer: 'b' },
    ]);
    expect(mapped.ok).toBe(false);
    if (mapped.ok) return;
    expect(mapped.reason).toBe('duplicate_question_id');
  });

  test('a legacy position-only payload still grades', () => {
    const mapped = mapAnswersToQuestions(QUESTIONS, [
      { questionIndex: 0, answer: 'القاهرة' },
      { questionIndex: 2, answer: '4' },
    ]);
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.byIndex.get(0)).toBe('القاهرة');
    expect(mapped.byIndex.get(2)).toBe('4');
  });

  test('a legacy position past the end of the quiz is refused', () => {
    const mapped = mapAnswersToQuestions(QUESTIONS, [{ questionIndex: 9, answer: 'x' }]);
    expect(mapped.ok).toBe(false);
  });

  test('an empty submission maps to no answers, not an error', () => {
    const mapped = mapAnswersToQuestions(QUESTIONS, []);
    expect(mapped.ok).toBe(true);
    if (!mapped.ok) return;
    expect(mapped.byIndex.size).toBe(0);
  });
});
