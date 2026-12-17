import type { QuizScoreRow } from './types';

/**
 * The numbers behind a student's card in the course students tab.
 *
 * The card used to read a table called `quiz_scores`, which does not exist, so
 * every query errored and the average always rendered as "—". The rows here are
 * `scores` rows: the same table the rest of the platform grades into.
 *
 * A quiz is scored out of its own total, so the average is the mean of the
 * per-quiz percentages, not the mean of raw marks. A row with total 0 is not a
 * percentage and is skipped rather than counted as a zero.
 */
export type PerformanceScore = {
  score: number;
  total: number;
  quiz_title?: string | null;
  completed_at?: string | null;
};

export function averageGradePercent(scores: PerformanceScore[] | null | undefined): number | null {
  const valid = (scores ?? []).filter((s) => Number(s?.total) > 0);
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, s) => acc + (Number(s.score) / Number(s.total)) * 100, 0);
  return Math.round(sum / valid.length);
}

export function toSubmissions(
  scores: PerformanceScore[] | null | undefined,
  fallbackTitle: string,
): Array<{ assignmentName: string; grade: number; total: number; submittedAt: string }> {
  return (scores ?? []).map((s) => ({
    assignmentName: s.quiz_title || fallbackTitle,
    grade: Number(s.score),
    total: Number(s.total),
    // The card's row type has always been a plain string; a score row without a
    // timestamp renders as empty rather than changing that contract.
    submittedAt: s.completed_at ?? '',
  }));
}
