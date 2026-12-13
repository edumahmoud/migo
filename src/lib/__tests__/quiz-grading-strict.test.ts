import { describe, expect, it } from 'bun:test';
import { gradeAnswer } from '../quiz-grading';

const completion = (correct: string) => ({ type: 'completion' as const, question: 'اكمل', correctAnswer: correct });

describe('completion answers, strict and lenient', () => {
  it('strict accepts the same word after normalisation', async () => {
    expect(await gradeAnswer(completion('الخلية'), 'الخليه', { strictCompletion: true })).toBe(true);
  });

  it('strict refuses a substring that lenient would accept', async () => {
    // «خلية» sits inside «الخلية», which the lenient path credits.
    expect(await gradeAnswer(completion('الخلية'), 'خلية', { strictCompletion: true })).toBe(false);
  });

  it('strict refuses an empty answer', async () => {
    expect(await gradeAnswer(completion('الخلية'), '   ', { strictCompletion: true })).toBe(false);
  });

  it('lenient keeps today behaviour: a close answer passes', async () => {
    expect(await gradeAnswer(completion('photosynthesis'), 'photosynthesi')).toBe(true);
  });
});
