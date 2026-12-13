import { describe, expect, test } from 'bun:test';
import {
  AUDIT_CATEGORIES,
  CATEGORY_ACTION_PATTERNS,
  categoryForAction,
  categoryLabel,
  eventCategory,
  isAuditCategory,
} from '../categories';

describe('audit categories', () => {
  test('every category has both labels', () => {
    for (const c of AUDIT_CATEGORIES) {
      expect(c.labelAr.length).toBeGreaterThan(0);
      expect(c.labelEn.length).toBeGreaterThan(0);
      expect(isAuditCategory(c.key)).toBe(true);
    }
  });

  test('the requested kinds are all present', () => {
    const keys = AUDIT_CATEGORIES.map((c) => c.key);
    for (const k of ['approval', 'rejection', 'creation', 'edit', 'deletion', 'permissions']) {
      expect(keys).toContain(k as never);
    }
  });

  test('a role change is a permissions event, not an edit', () => {
    expect(categoryForAction('user.role_changed')).toBe('permissions');
  });

  test('capability grants and revokes are permissions events', () => {
    expect(categoryForAction('supervisor_capabilities.updated')).toBe('permissions');
    expect(categoryForAction('capability.granted')).toBe('permissions');
    expect(categoryForAction('capability.revoked')).toBe('permissions');
  });

  test('approve and reject are their own categories, reject wins over approve in a code that has both', () => {
    expect(categoryForAction('refund.approved')).toBe('approval');
    expect(categoryForAction('refund.rejected')).toBe('rejection');
    expect(categoryForAction('refund_approve_rejected')).toBe('rejection');
  });

  test('create, edit and delete land where the admin expects', () => {
    expect(categoryForAction('user.created')).toBe('creation');
    expect(categoryForAction('user.status_changed')).toBe('edit');
    expect(categoryForAction('user.deleted')).toBe('deletion');
    expect(categoryForAction('audit.retention_purge')).toBe('deletion');
  });

  test('a grant of a free seat counts as an approval', () => {
    expect(categoryForAction('admin_grant_enrollment')).toBe('approval');
  });

  test('an unknown code keeps its stored category when that is a real one', () => {
    expect(categoryForAction('gateway.something_new', 'finance')).toBe('finance');
  });

  test('an unknown code with a domain category that is no longer a category falls back to system', () => {
    expect(categoryForAction('mystery.event', 'enrollment')).toBe('edit');
    expect(categoryForAction('mystery.event', 'nonsense')).toBe('system');
  });

  test('a stored row is classified from its action, so old rows group with new ones', () => {
    expect(eventCategory({ action: 'user.role_changed', category: 'user' })).toBe('permissions');
    expect(eventCategory({ action: 'auth.login_failed', category: 'auth' })).toBe('auth');
  });

  test('labels come out in the requested language and fall back to the key', () => {
    expect(categoryLabel('permissions', 'ar')).toBe('الصلاحيات والأدوار');
    expect(categoryLabel('permissions', 'en')).toBe('Permissions and roles');
    expect(categoryLabel('not_a_category', 'en')).toBe('not_a_category');
  });

  test('every filterable category has SQL patterns that cover its rule', () => {
    for (const key of ['approval', 'rejection', 'creation', 'edit', 'deletion', 'permissions', 'auth'] as const) {
      expect(CATEGORY_ACTION_PATTERNS[key].length).toBeGreaterThan(0);
    }
  });
});
