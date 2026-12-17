import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { decideUserDeletion } from '@/lib/auth/user-delete-guard';

describe('admin user delete guards', () => {
  test('refuses deleting your own account', () => {
    const d = decideUserDeletion({ callerId: 'u1', targetId: 'u1', targetRole: 'admin', superadminCount: 2 });
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.status).toBe(403);
      expect(d.error).toContain('حسابك الخاص');
    }
  });

  test('refuses deleting the last superadmin', () => {
    const d = decideUserDeletion({ callerId: 'admin-1', targetId: 'sa-1', targetRole: 'superadmin', superadminCount: 1 });
    expect(d.ok).toBe(false);
    if (!d.ok) {
      expect(d.status).toBe(409);
      expect(d.error).toContain('آخر حساب مدير عام');
    }
  });

  test('allows deleting a superadmin when another exists', () => {
    expect(decideUserDeletion({ callerId: 'admin-1', targetId: 'sa-1', targetRole: 'superadmin', superadminCount: 2 }).ok).toBe(true);
  });

  test('allows deleting an ordinary user', () => {
    expect(decideUserDeletion({ callerId: 'admin-1', targetId: 'st-1', targetRole: 'student', superadminCount: 1 }).ok).toBe(true);
  });

  test('self-delete is refused even for a superadmin', () => {
    const d = decideUserDeletion({ callerId: 'sa-1', targetId: 'sa-1', targetRole: 'superadmin', superadminCount: 3 });
    expect(d.ok).toBe(false);
  });

  test('the route applies the guard before the delete', () => {
    const src = readFileSync('src/app/api/admin/users/route.ts', 'utf8');
    const guardAt = src.indexOf('decideUserDeletion({');
    const deleteAt = src.indexOf(".from('users').delete()");
    expect(guardAt).toBeGreaterThan(-1);
    expect(deleteAt).toBeGreaterThan(guardAt);
    expect(src).toContain("if (!decision.ok)");
  });
});
