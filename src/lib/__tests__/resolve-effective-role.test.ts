import { describe, expect, test } from 'bun:test';
import { resolveEffectiveRole } from '@/lib/auth-helpers';

/**
 * The database role wins. The token claim is only a fallback for a failed read, and it can only
 * ever name one of the three admin-side roles — a claim that says "student" cannot make a
 * supervisor, and grants are still read from the database.
 */
describe('the role a request is judged by', () => {
  test('the database role always wins', () => {
    expect(resolveEffectiveRole('supervisor', 'student')).toBe('supervisor');
    expect(resolveEffectiveRole('admin', 'supervisor')).toBe('admin');
    expect(resolveEffectiveRole('student', 'supervisor')).toBe('student');
  });

  test('a failed read falls back to the token claim for the admin-side roles', () => {
    expect(resolveEffectiveRole(null, 'supervisor')).toBe('supervisor');
    expect(resolveEffectiveRole(null, 'admin')).toBe('admin');
    expect(resolveEffectiveRole(null, 'superadmin')).toBe('superadmin');
  });

  test('a claim that is not an admin-side role never becomes one', () => {
    expect(resolveEffectiveRole(null, 'student')).toBeNull();
    expect(resolveEffectiveRole(null, 'teacher')).toBeNull();
    expect(resolveEffectiveRole(null, 'anything')).toBeNull();
    expect(resolveEffectiveRole(null, undefined)).toBeNull();
    expect(resolveEffectiveRole(null, 42)).toBeNull();
  });
});
