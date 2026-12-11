import { describe, expect, test } from 'bun:test';
import { audienceForRole, isForRole, normalizeAudience } from '@/lib/announcement-audience';

describe('announcement audience', () => {
  test('an unknown or empty value falls back to everyone', () => {
    expect(normalizeAudience(undefined)).toBe('all');
    expect(normalizeAudience('')).toBe('all');
    expect(normalizeAudience('EVERYONE')).toBe('all');
    expect(normalizeAudience(' Students ')).toBe('students');
    expect(normalizeAudience('supervisors')).toBe('supervisors');
  });

  test('each app role maps to the audience it receives', () => {
    expect(audienceForRole('student')).toBe('students');
    expect(audienceForRole('teacher')).toBe('teachers');
    expect(audienceForRole('admin')).toBe('supervisors');
    expect(audienceForRole('superadmin')).toBe('supervisors');
    expect(audienceForRole('unknown')).toBeNull();
    expect(audienceForRole(null)).toBeNull();
  });

  test('an announcement for everyone reaches every role, including anonymous visitors', () => {
    for (const role of ['student', 'teacher', 'admin', 'superadmin', null, 'unknown']) {
      expect(isForRole('all', role)).toBe(true);
      expect(isForRole(undefined, role)).toBe(true);
    }
  });

  test('a targeted announcement reaches only its own role', () => {
    expect(isForRole('students', 'student')).toBe(true);
    expect(isForRole('students', 'teacher')).toBe(false);
    expect(isForRole('students', null)).toBe(false);
    expect(isForRole('teachers', 'teacher')).toBe(true);
    expect(isForRole('teachers', 'student')).toBe(false);
    expect(isForRole('supervisors', 'admin')).toBe(true);
    expect(isForRole('supervisors', 'superadmin')).toBe(true);
    expect(isForRole('supervisors', 'teacher')).toBe(false);
  });
});
