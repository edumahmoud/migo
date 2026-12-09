/**
 * The «محتاج متابعة؟» rule, in one place.
 *
 * Every threshold lives here so the rule changes in one line. It is built on
 * lectures, not days: attendance in AttenDo is not daily, so "the last two
 * days" would mean nothing.
 */
import { PERFORMANCE_WEIGHTS } from '@/lib/analytics-config';

export const FOLLOWUP = {
  /** Consecutive missed lectures that raise the flag (in one subject). */
  ABSENCE_STREAK: 2,
  /** A subject below this indicator raises the flag. */
  SUBJECT_PERCENT_FLOOR: 50,
  /** No activity at all for this many days raises the flag. */
  INACTIVITY_DAYS: 5,
} as const;

export { PERFORMANCE_WEIGHTS };

export type FollowupReason =
  | { kind: 'absence'; subject: string; consecutive: number; last_lecture: string | null; last_lecture_date: string | null }
  | { kind: 'subject'; subject: string; percent: number }
  | { kind: 'inactivity'; days: number };

export type FollowupVerdict =
  | { status: 'no_data'; reasons: [] }
  | { status: 'fine'; reasons: [] }
  | { status: 'needs_followup'; reasons: FollowupReason[] };

export interface FollowupSubjectInput {
  subject: string;
  percent: number | null;
  /** This subject's lectures, newest first. */
  lectures: Array<{ attended: boolean; title: string | null; date: string | null }>;
}

export interface FollowupInput {
  lectures_total: number;
  quizzes_graded: number;
  subjects: FollowupSubjectInput[];
  /** ISO time of the newest activity of any kind (attendance, submission, quiz, lesson). */
  last_activity_at: string | null;
  /** Fallback start when the student has never been active: enrolment or creation time. */
  started_at: string | null;
  now?: Date;
}

/** How many of the newest lectures in a row the student missed. */
export function countConsecutiveAbsences(lectures: Array<{ attended: boolean }>): number {
  let n = 0;
  for (const l of lectures) {
    if (l.attended) break;
    n += 1;
  }
  return n;
}

function daysSince(iso: string, now: Date): number {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 0;
  return Math.floor((now.getTime() - then) / (24 * 60 * 60 * 1000));
}

/**
 * The one rule:
 * - no lectures and nothing graded → «مفيش بيانات كفاية» (never a false alarm)
 * - missed the last FOLLOWUP.ABSENCE_STREAK lectures of a subject → follow up
 * - any subject indicator under FOLLOWUP.SUBJECT_PERCENT_FLOOR → follow up
 * - no activity for FOLLOWUP.INACTIVITY_DAYS days → follow up
 */
export function evaluateFollowup(input: FollowupInput): FollowupVerdict {
  const now = input.now ?? new Date();
  const hasData = input.lectures_total > 0 || input.quizzes_graded > 0;
  if (!hasData) return { status: 'no_data', reasons: [] };

  const reasons: FollowupReason[] = [];

  for (const subject of input.subjects) {
    const streak = countConsecutiveAbsences(subject.lectures);
    if (streak >= FOLLOWUP.ABSENCE_STREAK) {
      const newest = subject.lectures[0];
      reasons.push({
        kind: 'absence',
        subject: subject.subject,
        consecutive: streak,
        last_lecture: newest?.title ?? null,
        last_lecture_date: newest?.date ?? null,
      });
    }
    if (subject.percent !== null && subject.percent < FOLLOWUP.SUBJECT_PERCENT_FLOOR) {
      reasons.push({ kind: 'subject', subject: subject.subject, percent: subject.percent });
    }
  }

  const activityFrom = input.last_activity_at ?? input.started_at;
  if (activityFrom) {
    const days = daysSince(activityFrom, now);
    if (days >= FOLLOWUP.INACTIVITY_DAYS) reasons.push({ kind: 'inactivity', days });
  }

  if (reasons.length === 0) return { status: 'fine', reasons: [] };
  return { status: 'needs_followup', reasons };
}
