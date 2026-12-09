import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const SECTION = readFileSync('src/components/admin/admin-pending-enrollments-section.tsx', 'utf8');
const DASH = readFileSync('src/components/admin/admin-dashboard.tsx', 'utf8');
const ROUTE = readFileSync('src/app/api/admin/users/[id]/enrollments/route.ts', 'utf8');
const PANEL = readFileSync('src/components/admin/admin-manual-activation-panel.tsx', 'utf8');

describe('grants section is three tabs, not stacked cards', () => {
  test('each block sits in its own tab', () => {
    expect(SECTION).toContain('<Tabs defaultValue="grant">');
    expect(SECTION).toContain('<TabsContent value="grant"');
    expect(SECTION).toContain('<TabsContent value="pending"');
    expect(SECTION).toContain('<TabsContent value="activation"');
  });

  test('the counters live in the tab labels', () => {
    const list = SECTION.slice(SECTION.indexOf('<TabsList'), SECTION.indexOf('</TabsList>'));
    expect(list).toContain('rows.length');
    expect(list).toContain('activationCount');
  });

  test('the activation tab reads its count from the panel', () => {
    expect(SECTION).toContain('<AdminManualActivationPanel onCountChange={setActivationCount} />');
    expect(PANEL).toContain('onCountChange?.(pending.length)');
  });
});

describe('the admin user card lists a student’s subscriptions', () => {
  test('it reads the new endpoint instead of guessing', () => {
    expect(DASH).toContain('/api/admin/users/${target.id}/enrollments');
  });

  test('a granted seat carries the grant badge and its end date', () => {
    expect(DASH).toContain("row.method === 'admin_grant'");
    expect(DASH).toContain('admin.studentEnrollmentGrant');
    expect(DASH).toContain('admin.studentEnrollmentUntil');
  });

  test('the endpoint is admin-only and lists approved seats', () => {
    expect(ROUTE).toContain('requireAdmin(');
    expect(ROUTE).toContain("row.status === 'approved'");
    expect(ROUTE).toContain('grant_expires_at');
  });
});
