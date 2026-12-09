import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ENROLL = readFileSync('src/app/api/enrollment/route.ts', 'utf8');
const LINK = readFileSync('src/app/api/link-teacher-approve/route.ts', 'utf8');
const REVIEW = readFileSync('src/app/api/admin/enrollments/[id]/review/route.ts', 'utf8');

describe('teacher-add wiring (v257)', () => {
  test('the teacher add action decides the status instead of hardcoding approved', () => {
    expect(ENROLL).toContain('decideTeacherAddStatus(');
    expect(ENROLL).toContain('status: addStatus');
  });

  test('linking a teacher no longer enrols every course as approved', () => {
    expect(LINK).toContain('statusBySubject(');
    expect(LINK).toContain("status: statuses.get(subj.id) ?? 'pending'");
  });

  test('an administrator reviews a pending enrolment', () => {
    expect(REVIEW).toContain('requireAdmin(');
    expect(REVIEW).toContain("row.status !== 'pending'");
    expect(REVIEW).toContain("status: 'approved'");
  });

  test('a hand-added seat satisfies the period-required check (next_billing_at is written)', () => {
    // subject_students_period_required_check: an approved row with a period must
    // carry next_billing_at too, otherwise the insert is rejected at the DB.
    expect(ENROLL).toContain('next_billing_at: addExpiresAt');
    expect(ENROLL).not.toContain('next_billing_at: null,');
    expect(ENROLL).toContain('next_billing_at: expiresAt');
  });
});
