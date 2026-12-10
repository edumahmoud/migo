import { describe, expect, test } from 'bun:test';
import { lectureCounts } from '@/lib/student-overview';

const now = new Date('2026-12-10T12:00:00Z');
const day = (n: number) => new Date(now.getTime() + n * 86_400_000).toISOString();

describe('which lectures count towards attendance', () => {
  test('a lecture that took place after the student enrolled counts', () => {
    expect(
      lectureCounts({ sessionStartedAt: day(-3), lectureDate: day(-3), enrolledAt: day(-30), now }),
    ).toBe(true);
  });

  test('a lecture that happened before the student enrolled does not count', () => {
    expect(
      lectureCounts({ sessionStartedAt: day(-40), lectureDate: day(-40), enrolledAt: day(-30), now }),
    ).toBe(false);
  });

  test('a lecture scheduled for the future never counts, even with a session row', () => {
    expect(
      lectureCounts({ sessionStartedAt: day(7), lectureDate: day(7), enrolledAt: day(-30), now }),
    ).toBe(false);
  });

  test('a lecture on the enrolment day itself counts', () => {
    const at = day(-30);
    expect(lectureCounts({ sessionStartedAt: at, lectureDate: at, enrolledAt: at, now })).toBe(true);
  });

  test('a missing enrolment date does not exclude a past lecture', () => {
    expect(lectureCounts({ sessionStartedAt: day(-5), lectureDate: day(-5), enrolledAt: null, now })).toBe(true);
  });

  test('a missing lecture date falls back to when the session started', () => {
    expect(lectureCounts({ sessionStartedAt: day(-2), lectureDate: null, enrolledAt: day(-30), now })).toBe(true);
    expect(lectureCounts({ sessionStartedAt: day(-40), lectureDate: null, enrolledAt: day(-30), now })).toBe(false);
  });

  test('an unparseable session time never counts', () => {
    expect(lectureCounts({ sessionStartedAt: 'not-a-date', lectureDate: null, enrolledAt: null, now })).toBe(false);
  });
});
