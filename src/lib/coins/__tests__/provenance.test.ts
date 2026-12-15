import { describe, expect, test } from 'bun:test';
import { classifyQuiz, mayUseFreePath, quizHasQuestion } from '../provenance';

const studyQuiz = { id: 'q1', user_id: 'student-1', subject_id: null, summary_id: 'sum-1', questions: [{ question: 'ما هي عاصمة مصر؟' }] };
const courseExam = { id: 'q2', user_id: 'teacher-1', subject_id: 'sub-1', summary_id: null, questions: [{ question: 'اشرح دورة الماء' }] };

describe('quiz provenance decides the wallet question', () => {
  test('a quiz made from a summary is a study quiz', () => {
    expect(classifyQuiz(studyQuiz)).toBe('study_quiz');
  });

  test('a quiz attached to a course is a course exam', () => {
    expect(classifyQuiz(courseExam)).toBe('course_exam');
  });

  test('anything we cannot place is unknown, and unknown is treated as free', () => {
    expect(classifyQuiz(null)).toBe('unknown');
    expect(classifyQuiz({ subject_id: null, summary_id: null })).toBe('unknown');
  });

  test('the question must belong to the quiz, ignoring spacing and case', () => {
    expect(quizHasQuestion(courseExam.questions, '  اشرح   دورة الماء ')).toBe(true);
    expect(quizHasQuestion(courseExam.questions, 'سؤال مختلف')).toBe(false);
    expect(quizHasQuestion(null, 'أي سؤال')).toBe(false);
  });

  test('an enrolled student and the course teacher may use the free path; a stranger may not', () => {
    const base = { callerId: 'student-1', role: 'student', quiz: courseExam };
    expect(mayUseFreePath({ ...base, enrolledSubjectIds: ['sub-1'], taughtSubjectIds: [] })).toBe(true);
    expect(mayUseFreePath({ ...base, enrolledSubjectIds: [], taughtSubjectIds: [] })).toBe(false);
    expect(mayUseFreePath({ callerId: 'teacher-1', role: 'teacher', quiz: courseExam, enrolledSubjectIds: [], taughtSubjectIds: ['sub-1'] })).toBe(true);
    expect(mayUseFreePath({ callerId: 'admin-1', role: 'admin', quiz: courseExam, enrolledSubjectIds: [], taughtSubjectIds: [] })).toBe(true);
  });
});
