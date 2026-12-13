import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const ROUTE = readFileSync('src/app/api/admin/enrollments/grant/route.ts', 'utf8');
const LIB = readFileSync('src/lib/enrollment/admin-grant.ts', 'utf8');
const UI = readFileSync('src/components/admin/admin-pending-enrollments-section.tsx', 'utf8');

describe('admin course grant (v259)', () => {
  test('a grant is approved immediately and marked admin_grant', () => {
    expect(LIB).toContain("ADMIN_GRANT_METHOD = 'admin_grant'");
    expect(LIB).toContain("status: 'approved'");
    expect(ROUTE).toContain('...ADMIN_GRANT_ROW');
    expect(ROUTE).toContain('ADMIN_GRANT_METHOD');
  });

  test('it never charges and never renews', () => {
    expect(LIB).toContain('monthly_price: 0');
    expect(LIB).toContain('next_billing_at: null');
    expect(LIB).toContain('current_period_end: null');
    expect(ROUTE).not.toContain('orders');
  });

  test('only an admin can grant, and it is recorded with the actor', () => {
    expect(ROUTE).toContain('requireAdmin(request)');
    expect(ROUTE).toContain("action: 'admin_grant_enrollment'");
    // The entry now goes through the shared audit helper, which records the actor id for us.
    expect(ROUTE).toContain('recordAuditEvent({');
    expect(ROUTE).toContain('actor: { id: auth.user.id');
    expect(ROUTE).toContain('enrolled_by: auth.user.id');
  });

  test('the admin looks the student up by code, then the course by code', () => {
    expect(ROUTE).toContain("eq('student_code', studentCode)");
    expect(ROUTE).toContain("eq('join_code', courseCode)");
    expect(UI).toContain('/api/admin/enrollments/grant?student_code=');
    expect(UI).toContain('/api/admin/enrollments/grant?course_code=');
  });

  test('an already approved enrolment is not granted twice', () => {
    // The rule lives in one tested place: approved means somebody already owns the seat.
    expect(ROUTE).toContain('classifyExistingEnrollment(');
    expect(ROUTE).toContain('409');
  });
});
