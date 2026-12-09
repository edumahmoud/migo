import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { TEACHER_ADD_METHOD } from '@/lib/enrollment/teacher-add';

const GRANT_ROUTE = readFileSync('src/app/api/admin/enrollments/grant/route.ts', 'utf8');
const CRON = readFileSync('src/app/api/cron/expire-grants/route.ts', 'utf8');
const PAID_ACTIVATION = readFileSync('src/app/api/student/orders/verify-after-redirect/route.ts', 'utf8');
const SECTION = readFileSync('src/components/admin/admin-pending-enrollments-section.tsx', 'utf8');

describe('a grant never touches a seat that is already somebody’s', () => {
  test('eligibility is decided before anything is written', () => {
    const eligibility = GRANT_ROUTE.indexOf('classifyExistingEnrollment(');
    const write = GRANT_ROUTE.indexOf(".from('subject_students')");
    expect(eligibility).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(-1);
    // the check sits in the loop, before the upsert that creates the grant
    expect(eligibility).toBeLessThan(GRANT_ROUTE.indexOf('.upsert('));
  });

  test('a paid student is refused, not skipped silently', () => {
    expect(GRANT_ROUTE).toContain("'غير مؤهل — دافع بالفعل'");
    expect(GRANT_ROUTE).toContain(": 'ineligible'");
    expect(GRANT_ROUTE).toContain('409');
  });

  test('the refusal happens before the upsert, so the paid row is untouched', () => {
    const blocked = GRANT_ROUTE.indexOf("eligibility !== 'eligible'");
    const upsert = GRANT_ROUTE.indexOf('.upsert(');
    expect(blocked).toBeGreaterThan(-1);
    expect(blocked).toBeLessThan(upsert);
    expect(GRANT_ROUTE.slice(blocked, upsert)).toContain('continue;');
  });
});

describe('a late payment wins, and the expiry cron cannot take it away', () => {
  test('paying writes the seat as self_paid, whatever it was before', () => {
    expect(PAID_ACTIVATION).toContain("enrollment_method: 'self_paid'");
    expect(PAID_ACTIVATION).toContain("status: 'approved'");
    // the payment path never looks at the grant fields, so a grant cannot block it
    expect(PAID_ACTIVATION).not.toContain('grant_expires_at');
    expect(PAID_ACTIVATION).not.toContain('admin_grant');
  });

  test('the cron closes granted seats only, never a paid one', () => {
    // Granted seats are an admin's grant and a teacher's hand-added seat. A
    // paid seat is somebody's purchase and must never be closed by this cron.
    expect(CRON).toContain(".in('enrollment_method', ['admin_grant', TEACHER_ADD_METHOD])");
    expect(CRON).not.toContain("'self_paid'");
    expect(CRON).not.toContain("'agent_register'");
    expect(CRON).toContain(".eq('status', 'approved')");
    expect(CRON).toContain(".lt('grant_expires_at', now)");
  });
});

describe('the grant form sends the period and blocks ineligible students', () => {
  test('the chosen period travels with the request', () => {
    expect(SECTION).toContain('duration,');
    expect(SECTION).toContain("value=\"days\"");
    expect(SECTION).toContain('grantExpiryFor(new Date(), duration)');
  });

  test('an ineligible student is marked in the list and counted in the dialog', () => {
    expect(SECTION).toContain("s.status === 'ineligible'");
    expect(SECTION).toContain('pendingEnrollments.grant.chipPaid');
    expect(SECTION).toContain('pendingEnrollments.grant.confirmBlocked');
  });

  test('the confirm button is dead when nobody is eligible', () => {
    expect(SECTION).toContain('disabled={!course || foundStudents.length === 0 || granting}');
    expect(SECTION).toContain('pendingEnrollments.grant.noEligible');
  });
});
