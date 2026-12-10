import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ME = readFileSync('src/app/api/student/activation/me/route.ts', 'utf8');

describe('the available-courses dialog never follows the teacher-visibility switch', () => {
  test('it does not read the platform switch at all', () => {
    // The switch decides one thing only: whether the teachers page offers a
    // «كل المعلمين» tab. The courses dialog is always the linked teachers.
    expect(ME).not.toContain('getShowAllPublishedTeachers');
    expect(ME).not.toContain('showAllPublished');
  });

  test('the course list is always narrowed to the linked teachers', () => {
    expect(ME).toContain("subjectQuery = subjectQuery.in('teacher_id', teacherIds)");
    expect(ME).toContain("if (teacherIds.length > 0)");
  });

  test('linked means an approved teacher_student_links row', () => {
    expect(ME).toContain(".eq('status', 'approved')");
    expect(ME).not.toContain("'prospect'");
  });

  test('it only lists published courses and still writes nothing', () => {
    expect(ME).toContain(".eq('is_paused', false)");
    expect(ME).toContain(".eq('subscription_open', true)");
    expect(ME).not.toContain('.insert(');
    expect(ME).not.toContain('.upsert(');
  });
});
