import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const SECTION = readFileSync('src/components/admin/admin-pending-enrollments-section.tsx', 'utf8');
const DASH = readFileSync('src/components/admin/admin-dashboard.tsx', 'utf8');
const LIST = readFileSync('src/app/api/admin/enrollments/pending/route.ts', 'utf8');
const NAV = readFileSync('src/lib/admin-nav-items.tsx', 'utf8');

describe('admin pending-enrollments screen', () => {
  test('the list only shows teacher-added pending enrolments', () => {
    expect(LIST).toContain("eq('status', 'pending')");
    expect(LIST).toContain("eq('enrollment_method', 'teacher_add')");
    expect(LIST).toContain('requireAdmin(');
  });

  test('approve and reject call the review endpoint', () => {
    expect(SECTION).toContain('/review');
    expect(SECTION).toContain("action === 'approve'");
  });

  test('the admin dashboard has a section for it', () => {
    expect(DASH).toContain('AdminPendingEnrollmentsSection');
    // The nav entry lives in its own module so the profile screen can share it.
    expect(NAV).toContain("id: 'pendingEnrollments'");
  });
});
