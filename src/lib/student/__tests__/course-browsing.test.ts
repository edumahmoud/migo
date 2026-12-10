// =====================================================
// Course browsing — Tests
// =====================================================
// The course tab went empty in production because its list was gated on the
// teacher-tab switch. These tests keep it independent of that switch.

import { describe, expect, test } from 'bun:test';
import { courseBrowsingTeachers } from '../course-browsing';

describe('courseBrowsingTeachers', () => {
  test('every published teacher feeds the course tab when the platform allows it', () => {
    const all = [{ id: 't1' }, { id: 't2' }];
    const linked = [{ id: 't1' }];
    expect(courseBrowsingTeachers(all, linked)).toEqual(all);
  });

  test('falls back to the linked teachers when the platform shows no others', () => {
    const linked = [{ id: 't1' }];
    expect(courseBrowsingTeachers([], linked)).toEqual(linked);
  });

  test('an empty platform and no links give an empty list, never a crash', () => {
    expect(courseBrowsingTeachers([], [])).toEqual([]);
  });
});
