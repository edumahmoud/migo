import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * A promoted supervisor must not be shown a student-prefixed code. The admin
 * role gets its own A- code (v344) and the screen shows that one; the old code
 * stays accepted at sign-in as an alias so nobody is locked out.
 */

const ROUTE = readFileSync('src/app/api/admin/supervisor-capabilities/route.ts', 'utf8');
const SCREEN = readFileSync('src/components/admin/admin-supervisor-permissions-section.tsx', 'utf8');
const LOGIN = readFileSync('src/lib/tg-login-identifier.ts', 'utf8');
const MIGRATION = readFileSync('supabase/migrations/v344_role_prefixed_codes.sql', 'utf8');

describe('role codes', () => {
  test('the admin role gets an A- code', () => {
    expect(MIGRATION).toContain("ADD COLUMN IF NOT EXISTS admin_code TEXT UNIQUE");
    expect(MIGRATION).toContain("NEW.role IN ('admin', 'superadmin')");
    expect(MIGRATION).toContain("'A', 'public.admin_code_seq', 'admin_code'");
  });

  test('the teacher keeps T- and the student keeps S-', () => {
    expect(MIGRATION).not.toContain('teacher_code_seq'); // untouched by this migration
    expect(MIGRATION).not.toContain('student_code_seq');
  });

  test('the old code still signs in', () => {
    expect(LOGIN).toContain('student_code.eq.${code}');
    expect(LOGIN).toContain('admin_code.eq.${code}');
  });

  test('the screen shows the current role code first', () => {
    expect(ROUTE).toContain('admin_code');
    expect(SCREEN).toContain('r.admin_code ?? r.student_code');
  });
});
