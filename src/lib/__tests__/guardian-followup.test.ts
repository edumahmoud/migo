import { describe, expect, test } from 'bun:test';
import { FOLLOWUP, countConsecutiveAbsences, evaluateFollowup } from '@/lib/guardian-followup';

const now = new Date('2026-12-10T12:00:00Z');

function lecture(attended: boolean, title = 'محاضرة', date = '2026-12-09T10:00:00Z') {
  return { attended, title, date };
}

describe('consecutive absences', () => {
  test('counts from the newest lecture backwards', () => {
    expect(countConsecutiveAbsences([lecture(false), lecture(false), lecture(true)])).toBe(2);
    expect(countConsecutiveAbsences([lecture(true), lecture(false), lecture(false)])).toBe(0);
    expect(countConsecutiveAbsences([])).toBe(0);
  });
});

describe('the follow-up rule', () => {
  test('a student with no lectures and nothing graded is «no data», never an alarm', () => {
    const v = evaluateFollowup({ lectures_total: 0, quizzes_graded: 0, subjects: [], last_activity_at: null, started_at: null, now });
    expect(v.status).toBe('no_data');
  });

  test('one missed lecture does not raise the flag on its own', () => {
    const v = evaluateFollowup({
      lectures_total: 3,
      quizzes_graded: 1,
      subjects: [{ subject: 'كيمياء', percent: 80, lectures: [lecture(false), lecture(true), lecture(true)] }],
      last_activity_at: '2026-12-09T10:00:00Z',
      started_at: '2026-11-01T10:00:00Z',
      now,
    });
    expect(v.status).toBe('fine');
  });

  test('missing the last two lectures raises the flag with the subject named', () => {
    const v = evaluateFollowup({
      lectures_total: 4,
      quizzes_graded: 1,
      subjects: [{ subject: 'كيمياء', percent: 80, lectures: [lecture(false), lecture(false), lecture(true)] }],
      last_activity_at: '2026-12-09T10:00:00Z',
      started_at: '2026-11-01T10:00:00Z',
      now,
    });
    expect(v.status).toBe('needs_followup');
    const reason = v.reasons[0];
    expect(reason.kind).toBe('absence');
    if (reason.kind === 'absence') {
      expect(reason.consecutive).toBe(FOLLOWUP.ABSENCE_STREAK);
      expect(reason.subject).toBe('كيمياء');
    }
  });

  test('a subject under 50% raises the flag, 51% does not', () => {
    const base = {
      lectures_total: 3,
      quizzes_graded: 1,
      last_activity_at: '2026-12-09T10:00:00Z',
      started_at: '2026-11-01T10:00:00Z',
      now,
    };
    const low = evaluateFollowup({ ...base, subjects: [{ subject: 'فيزياء', percent: 49, lectures: [lecture(true)] }] });
    expect(low.status).toBe('needs_followup');
    expect(low.reasons[0]).toMatchObject({ kind: 'subject', subject: 'فيزياء', percent: 49 });

    const ok = evaluateFollowup({ ...base, subjects: [{ subject: 'فيزياء', percent: 51, lectures: [lecture(true)] }] });
    expect(ok.status).toBe('fine');
  });

  test('no activity for five days raises the flag, four does not', () => {
    const subject = { subject: 'أحياء', percent: 70, lectures: [lecture(true)] };
    const five = evaluateFollowup({
      lectures_total: 1, quizzes_graded: 1, subjects: [subject],
      last_activity_at: '2026-12-05T11:00:00Z', started_at: '2026-11-01T10:00:00Z', now,
    });
    expect(five.status).toBe('needs_followup');
    expect(five.reasons[0]).toMatchObject({ kind: 'inactivity', days: 5 });

    const four = evaluateFollowup({
      lectures_total: 1, quizzes_graded: 1, subjects: [subject],
      last_activity_at: '2026-12-06T12:00:00Z', started_at: '2026-11-01T10:00:00Z', now,
    });
    expect(four.status).toBe('fine');
  });

  test('a new student with lectures but no grades and recent activity is not flagged', () => {
    const v = evaluateFollowup({
      lectures_total: 2, quizzes_graded: 0,
      subjects: [{ subject: 'أحياء', percent: null, lectures: [lecture(true), lecture(true)] }],
      last_activity_at: '2026-12-09T10:00:00Z', started_at: '2026-12-08T10:00:00Z', now,
    });
    expect(v.status).toBe('fine');
  });
});
