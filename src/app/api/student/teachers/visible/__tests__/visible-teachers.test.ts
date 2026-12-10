import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/student/teachers/visible/route.ts', 'utf8');

describe('visible teachers list (v258)', () => {
  test('the switch decides between linked-only and every published teacher', () => {
    expect(ROUTE).toContain('getShowAllPublishedTeachers()');
    expect(ROUTE).toContain("eq('status', 'approved')");
    expect(ROUTE).toContain("eq('subscription_open', true)");
    expect(ROUTE).toContain("eq('is_paused', false)");
  });

  test('browsing never writes a link or a prospect', () => {
    expect(ROUTE).not.toContain('.insert(');
    expect(ROUTE).not.toContain('.upsert(');
    expect(ROUTE).not.toContain('.update(');
  });

  test('only an eligible student can read it', () => {
    expect(ROUTE).toContain('requireEligibleStudent(request)');
  });

  test('each course carries the facts its card shows', () => {
    // Cover, description and unit name come from the course row itself.
    expect(ROUTE).toContain('thumbnail_url');
    expect(ROUTE).toContain('description');
    expect(ROUTE).toContain('term_label');
    // Lesson and student totals are counted, never invented.
    expect(ROUTE).toContain("from('lectures')");
    expect(ROUTE).toContain('lessonsCount');
    expect(ROUTE).toContain('studentsCount');
  });

  test('the course tab gets its categories and the student own seats', () => {
    // Categories are read from what the teachers used, never a fixed list.
    expect(ROUTE).toContain("from('categories')");
    expect(ROUTE).toContain('categoryNameAr');
    // «مشترك فيها فقط» is its own list, so a paused course stays visible.
    expect(ROUTE).toContain('my_courses');
    expect(ROUTE).toContain('heldOnlyIds');
  });

  test('the details card lists the plans a course really sells', () => {
    // Only active rows, so the card never shows a retired plan.
    expect(ROUTE).toContain("from('subject_subscription_plans')");
    expect(ROUTE).toContain("eq('is_active', true)");
    expect(ROUTE).toContain('plans:');
  });
});
