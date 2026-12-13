import { describe, expect, test } from 'bun:test';
import { buildAuditRow } from '../record';

const actor = { id: 'u-1', email: 'someone@example.com', name: 'سارة منصور', role: 'supervisor', code: 'S-645' };

describe('the shared audit row', () => {
  test('carries who, what, on what, and the change', () => {
    const row = buildAuditRow({
      action: 'supervisor_capabilities.updated',
      actor,
      target: { type: 'user', id: 'u-2', label: 'خالد فؤاد' },
      before: { capabilities: ['dashboard.read'] },
      after: { capabilities: ['dashboard.read', 'users.read'] },
      changedFields: ['capabilities'],
      reason: 'granted 1, revoked 0',
    });
    expect(row.category).toBe('permissions');
    expect(row.actor_id).toBe('u-1');
    expect(row.actor_role).toBe('supervisor');
    expect(row.metadata.actor_name).toBe('سارة منصور');
    expect(row.metadata.actor_code).toBe('S-645');
    expect(row.target_type).toBe('user');
    expect(row.target_label).toBe('خالد فؤاد');
    expect(row.changed_fields).toEqual(['capabilities']);
    expect(row.outcome).toBe('success');
  });

  test('the category follows the action when none is given', () => {
    expect(buildAuditRow({ action: 'user.deleted', actor }).category).toBe('deletion');
    expect(buildAuditRow({ action: 'refund_request.rejected', actor }).category).toBe('rejection');
    expect(buildAuditRow({ action: 'refund_request.executed', actor }).category).toBe('finance');
  });

  test('an explicit category wins', () => {
    expect(buildAuditRow({ action: 'refund_request.executed', category: 'finance', actor }).category).toBe('finance');
  });

  test('the platform admin is recorded like everyone else', () => {
    const row = buildAuditRow({ action: 'data_purge.executed', actor: { id: 'admin-1', email: 'boss@example.com', role: 'superadmin', name: 'المدير' }, target: { type: 'data_purge', id: 'b-1' } });
    expect(row.actor_id).toBe('admin-1');
    expect(row.actor_role).toBe('superadmin');
    expect(row.metadata.actor_name).toBe('المدير');
  });

  test('empty change sets are stored as null rather than an empty list', () => {
    expect(buildAuditRow({ action: 'auth.logout', actor, changedFields: [] }).changed_fields).toBeNull();
  });
});
