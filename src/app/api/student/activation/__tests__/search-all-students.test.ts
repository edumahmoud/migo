import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const COURSES = readFileSync('src/app/api/student/activation/courses/route.ts', 'utf8');
const LINK = readFileSync('src/app/api/student/activation/link-teacher/route.ts', 'utf8');
const SUBJECTS = readFileSync('src/components/shared/subjects-section.tsx', 'utf8');

describe('course and teacher search works for every eligible student', () => {
  test('the lookup routes no longer require a pending account', () => {
    expect(COURSES).toContain('requireEligibleStudent');
    expect(COURSES).not.toContain('requirePendingStudent');
    expect(LINK).toContain('requireEligibleStudent');
    expect(LINK).not.toContain('requirePendingStudent');
  });

  test('the lookup itself writes nothing', () => {
    expect(COURSES).not.toContain('.insert(');
    expect(COURSES).not.toContain('.upsert(');
    expect(COURSES).not.toContain('teacher_student_links").insert');
  });

  test('the dialog search uses the lookup for teacher and course codes', () => {
    expect(SUBJECTS).toContain('/api/student/activation/courses?');
    expect(SUBJECTS).toContain("/^T-/i.test(code)");
  });

  test('the prospect row is written at the buy tap, before the order', () => {
    const link = SUBJECTS.indexOf("'/api/student/activation/link-teacher'");
    const order = SUBJECTS.indexOf("fetch('/api/student/orders'", link);
    expect(link).toBeGreaterThan(-1);
    expect(order).toBeGreaterThan(link);
  });

  test('link-teacher only ever writes a prospect row', () => {
    expect(LINK).toContain("status: 'prospect'");
    expect(LINK).not.toContain("status: 'approved',\n          initiated_by");
  });
});
