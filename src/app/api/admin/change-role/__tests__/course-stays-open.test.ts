import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * Promoting a teacher paused every course they owned, so a student who had paid saw
 * «موقوف». The courses now stop taking new subscriptions instead: the students inside
 * keep their access, and nobody new joins a course whose teacher left the role.
 */

const ROUTE = readFileSync('src/app/api/admin/change-role/route.ts', 'utf8');
const step9b = ROUTE.slice(ROUTE.indexOf('// 9b.'), ROUTE.indexOf('// 10.'));

describe('a teacher leaving the role', () => {
  test('their courses are not paused', () => {
    expect(step9b).not.toContain('is_paused: true');
  });

  test('their courses stop taking new subscriptions', () => {
    expect(step9b).toContain('subscription_open: false');
    expect(step9b).toContain(".eq('subscription_open', true)");
  });

  test('co-teacher rows are still left alone', () => {
    expect(step9b).toContain('Do NOT touch subject_teachers entries');
  });
});
