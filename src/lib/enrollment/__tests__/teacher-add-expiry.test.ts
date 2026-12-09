import { describe, expect, test } from 'bun:test';
import { decideTeacherAddStatus, teacherAddApprovalExpiry } from '../teacher-add';

describe('teacher-added seats carry a period', () => {
  test('a free course enrols immediately, a paid one waits for an admin', () => {
    expect(decideTeacherAddStatus(0)).toBe('approved');
    expect(decideTeacherAddStatus(null)).toBe('approved');
    expect(decideTeacherAddStatus(350)).toBe('pending');
  });

  test('the approval re-measures the period the teacher chose, from the approval instant', () => {
    const requestedAt = new Date('2026-12-01T10:00:00.000Z');
    const requestedEnd = new Date('2027-01-01T10:00:00.000Z'); // one calendar month
    const approvedAt = new Date('2026-12-04T15:30:00.000Z'); // three days of review
    const expires = teacherAddApprovalExpiry(
      { enrolled_at: requestedAt.toISOString(), grant_expires_at: requestedEnd.toISOString() },
      approvedAt,
    );
    expect(new Date(expires).getTime()).toBe(approvedAt.getTime() + (requestedEnd.getTime() - requestedAt.getTime()));
  });

  test('a row with no stored period falls back to thirty days from approval', () => {
    const approvedAt = new Date('2026-12-04T15:30:00.000Z');
    const expires = teacherAddApprovalExpiry({ enrolled_at: null, grant_expires_at: null }, approvedAt);
    expect(new Date(expires).getTime()).toBe(approvedAt.getTime() + 30 * 24 * 60 * 60 * 1000);
  });
});
