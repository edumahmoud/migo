import { describe, it, expect } from 'bun:test';
import { canUseAdminSide, ADMIN_SIDE_ROLES } from '../admin-side-role';

describe('who may reach the admin side', () => {
  it('lets the two admin roles in, as before', () => {
    expect(canUseAdminSide('admin')).toBe(true);
    expect(canUseAdminSide('superadmin')).toBe(true);
  });

  it('lets a supervisor in, because their capabilities decide what they can do', () => {
    expect(canUseAdminSide('supervisor')).toBe(true);
    expect(ADMIN_SIDE_ROLES).toContain('supervisor');
  });

  it('still refuses everyone else', () => {
    for (const role of ['student', 'teacher', 'registration_agent', '', null, undefined, 0, {}]) {
      expect(canUseAdminSide(role)).toBe(false);
    }
  });
});
