import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const SECTIONS = readFileSync('src/lib/admin/sections.ts', 'utf8');
const SECTION_UI = readFileSync('src/components/admin/admin-pending-enrollments-section.tsx', 'utf8');
const PANEL = readFileSync('src/components/admin/admin-manual-activation-panel.tsx', 'utf8');
const TEACHER_GRANT = readFileSync('src/app/api/teacher/enrollments/grant/route.ts', 'utf8');

describe('grants section (v259)', () => {
  test('the section name lives in one place', () => {
    expect(SECTIONS).toContain("GRANTS_SECTION_TITLE = 'المنح والتفعيل'");
    expect(SECTION_UI).toContain('{GRANTS_SECTION_TITLE}');
    expect(SECTION_UI).not.toContain("t('pendingEnrollments.title')");
  });

  test('manual activation requests now render inside the grants section', () => {
    expect(SECTION_UI).toContain('<AdminManualActivationPanel onCountChange={setActivationCount} />');
    expect(PANEL).toContain('/api/admin/manual-activation-requests');
  });

  test('a teacher grant waits for the admin and never charges', () => {
    expect(TEACHER_GRANT).toContain('requireTeacher(request)');
    expect(TEACHER_GRANT).toContain("status: 'pending'");
    expect(TEACHER_GRANT).toContain('TEACHER_ADD_METHOD');
    expect(TEACHER_GRANT).not.toContain("from('orders')");
    expect(TEACHER_GRANT).toContain("eq('teacher_id', auth.user.id)");
  });
});
