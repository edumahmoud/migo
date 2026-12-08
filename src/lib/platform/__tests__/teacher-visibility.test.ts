import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const LIB = readFileSync('src/lib/platform/teacher-visibility.ts', 'utf8');
const ROUTE = readFileSync('src/app/api/admin/teacher-visibility/route.ts', 'utf8');
const MIGRATION = readFileSync('supabase/migrations/v258_show_all_published_teachers.sql', 'utf8');

describe('teacher visibility switch (v258)', () => {
  test('defaults to OFF and lives on institution_settings', () => {
    expect(LIB).toContain('DEFAULT_SHOW_ALL_PUBLISHED_TEACHERS = false');
    expect(LIB).toContain("from('institution_settings')");
    expect(MIGRATION).toContain('show_all_published_teachers boolean NOT NULL DEFAULT false');
  });

  test('only an admin can change it', () => {
    expect(ROUTE).toContain('requireAdmin(request)');
    expect(ROUTE).toContain('authErrorResponse(auth)');
  });

  test('the write is a plain boolean, never a silent auto-enable', () => {
    expect(ROUTE).toContain("typeof raw !== 'boolean'");
    expect(ROUTE).toContain('setShowAllPublishedTeachers(raw)');
  });
});
