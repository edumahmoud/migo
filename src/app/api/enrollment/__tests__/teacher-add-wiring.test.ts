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

describe('a teacher-created seat always ends (v258)', () => {
  const GRANT = readFileSync('src/app/api/teacher/enrollments/grant/route.ts', 'utf8');
  const HELPER = readFileSync('src/lib/enrollment/teacher-add.ts', 'utf8');
  const SECTION = readFileSync('src/components/shared/subjects-section.tsx', 'utf8');
  const MIGRATION = readFileSync('supabase/migrations/v258_teacher_add_expiry.sql', 'utf8');

  test('the grant route writes an end with the seat', () => {
    expect(GRANT).toContain('grant_expires_at: expiresAt');
    expect(GRANT).toContain('defaultTeacherAddExpiry(');
  });

  test('linking a teacher writes an end on every auto-enrolled seat', () => {
    expect(LINK).toContain('grant_expires_at: expiresAt');
    expect(LINK).toContain('grant_expires_at: bulkExpiresAt');
  });

  test('the default period is one month', () => {
    expect(HELPER).toContain('DEFAULT_TEACHER_ADD_DAYS = 30');
  });

  test('the student card no longer renders a teacher_add seat as permanent', () => {
    expect(SECTION).not.toContain("isPermanent = sub.enrollment_method === 'teacher_add'");
    expect(SECTION).toContain("isPermanent = sub.enrollment_method === 'agent_register'");
  });

  test('a teacher_add seat gets the «ممنوح» badge', () => {
    expect(SECTION).toContain("grantMethod === 'teacher_add'");
    expect(SECTION).toContain('grantedBadgeTeacher');
  });

  test('rows created before the fix are backfilled, and only those', () => {
    expect(MIGRATION).toContain("enrollment_method = 'teacher_add'");
    expect(MIGRATION).toContain('grant_expires_at IS NULL');
  });
});
