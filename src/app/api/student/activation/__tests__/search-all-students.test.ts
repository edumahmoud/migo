import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const COURSES = readFileSync('src/app/api/student/activation/courses/route.ts', 'utf8');
const LINK = readFileSync('src/app/api/student/activation/link-teacher/route.ts', 'utf8');
const DASH = readFileSync('src/components/student/student-dashboard.tsx', 'utf8');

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

  test('the teachers section searches by teacher code through the read-only lookup', () => {
    expect(DASH).toContain('/api/teachers/search');
    expect(DASH).not.toContain("fetch('/api/link-teacher'");
  });

  test('the prospect row is written at the buy tap, before the order', () => {
    const link = DASH.indexOf("'/api/student/activation/link-teacher'");
    const order = DASH.indexOf("fetch('/api/student/orders'", link);
    expect(link).toBeGreaterThan(-1);
    expect(order).toBeGreaterThan(link);
  });

  test('link-teacher only ever writes a prospect row', () => {
    expect(LINK).toContain("status: 'prospect'");
    expect(LINK).not.toContain("status: 'approved',\n          initiated_by");
  });
});
