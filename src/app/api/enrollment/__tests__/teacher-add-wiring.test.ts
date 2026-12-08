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
});
