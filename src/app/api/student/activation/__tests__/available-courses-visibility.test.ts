import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ME = readFileSync('src/app/api/student/activation/me/route.ts', 'utf8');

describe('the available-courses dialog follows the teacher-visibility switch', () => {
  test('it reads the platform switch', () => {
    expect(ME).toContain('getShowAllPublishedTeachers');
  });

  test('with the switch ON the course list is not narrowed to linked teachers', () => {
    // The .in('teacher_id', …) filter must be behind the switch, not applied always.
    expect(ME).toContain('if (!showAllPublished) subjectQuery = subjectQuery.in(');
    expect(ME).not.toContain(".in('teacher_id', teacherIds)\n      .eq('is_paused', false)");
  });

  test('the switch path only lists published courses and still writes nothing', () => {
    expect(ME).toContain(".eq('is_paused', false)");
    expect(ME).toContain(".eq('subscription_open', true)");
    expect(ME).not.toContain('.insert(');
    expect(ME).not.toContain('.upsert(');
  });
});
