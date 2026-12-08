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
});
