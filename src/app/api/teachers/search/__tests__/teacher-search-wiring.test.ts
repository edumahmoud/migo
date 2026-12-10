import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/teachers/search/route.ts', 'utf8');
const DASH = readFileSync('src/components/student/student-dashboard.tsx', 'utf8');
const SUBJECTS = readFileSync('src/components/shared/subjects-section.tsx', 'utf8');

describe('teacher search is read-only (v257)', () => {
  test('the endpoint never writes a link', () => {
    expect(ROUTE).not.toContain(".from('teacher_student_links')");
    expect(ROUTE).not.toContain('.from("teacher_student_links")');
    expect(ROUTE).not.toContain('.insert(');
    expect(ROUTE).not.toContain('.upsert(');
  });

  test('it returns the teacher and their published courses', () => {
    expect(ROUTE).toContain("eq('is_paused', false)");
    expect(ROUTE).toContain("eq('subscription_open', true)");
    expect(ROUTE).toContain('courses,');
  });

  test('the student dashboard searches through it, and never links', () => {
    expect(DASH).toContain('/api/teachers/search');
    expect(DASH).not.toContain("fetch('/api/link-teacher'");
  });

  test('the courses section sells nothing: the code search lives in the teachers section', () => {
    expect(SUBJECTS).not.toContain("t('student.enterJoinCode')");
    expect(SUBJECTS).not.toContain("t('subjectsSection.availableCoursesTitle')");
    expect(DASH).toContain("t('student.searchModeCourse')");
  });
});
