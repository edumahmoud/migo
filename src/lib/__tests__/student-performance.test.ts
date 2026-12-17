import { describe, expect, test } from 'bun:test';
import { averageGradePercent, toSubmissions } from '@/lib/student-performance';

/**
 * The student card in the course students tab read a table that does not exist
 * (`quiz_scores`), so its query always errored and the average always rendered
 * "—". These are the numbers it should show from real `scores` rows.
 */

describe('the average on a student card', () => {
  test('averages per-quiz percentages, not raw marks', () => {
    // 7/10 = 70%, 8/10 = 80%, 3/5 = 60%  ->  70
    const avg = averageGradePercent([
      { score: 7, total: 10 },
      { score: 8, total: 10 },
      { score: 3, total: 5 },
    ]);
    expect(avg).toBe(70);
  });

  test('two perfect scores average 100, not 20', () => {
    expect(averageGradePercent([{ score: 10, total: 10 }, { score: 20, total: 20 }])).toBe(100);
  });

  test('a quiz with total 0 is skipped instead of counted as a zero', () => {
    expect(averageGradePercent([{ score: 0, total: 0 }, { score: 9, total: 10 }])).toBe(90);
  });

  test('no scores is null, which the card renders as —', () => {
    expect(averageGradePercent([])).toBeNull();
    expect(averageGradePercent(null)).toBeNull();
    expect(averageGradePercent([{ score: 0, total: 0 }])).toBeNull();
  });

  test('submissions carry the quiz title and fall back to a label', () => {
    const rows = toSubmissions(
      [{ score: 7, total: 10, quiz_title: 'اختبار: تطبيقات الموبايل', completed_at: '2026-12-16T07:51:46Z' }],
      'اختبار',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      assignmentName: 'اختبار: تطبيقات الموبايل',
      grade: 7,
      total: 10,
      submittedAt: '2026-12-16T07:51:46Z',
    });
    expect(toSubmissions([{ score: 1, total: 2, quiz_title: null }], 'اختبار')[0].assignmentName).toBe('اختبار');
    // a row with no completed_at keeps the string contract
    expect(toSubmissions([{ score: 1, total: 2 }], 'اختبار')[0].submittedAt).toBe('');
  });
});

describe('the students tab reads a table that exists', () => {
  const src = require('fs').readFileSync('src/components/course/tabs/students-tab.tsx', 'utf8') as string;

  test('it no longer queries quiz_scores', () => {
    expect(src.includes("from('quiz_scores')")).toBe(false);
  });

  test('it queries scores through the subject quizzes', () => {
    expect(src.includes("from('scores')")).toBe(true);
    expect(src.includes("from('quizzes')")).toBe(true);
    expect(src.includes(".in('quiz_id', quizIds)")).toBe(true);
  });

  test('a failed lookup is logged instead of silently showing —', () => {
    expect(src.includes('[students-tab] scores lookup failed')).toBe(true);
  });
});
