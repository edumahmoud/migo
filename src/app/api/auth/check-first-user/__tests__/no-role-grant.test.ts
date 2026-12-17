import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/app/api/auth/check-first-user/route.ts', 'utf8');

describe('a login never grants a role', () => {
  test('the route no longer promotes anyone', () => {
    expect(src).not.toContain('tryPromoteToSuperadmin');
    expect(src).not.toContain('Promoting user');
    // The only superadmin mention left is the echo of a role the DB already holds.
    expect(src).toContain('REFUSED promotion');
    expect(src).toContain('promoted: false');
  });

  test('it does not write app_metadata from a login path', () => {
    expect(src).not.toContain('syncAppMetadata');
    expect(src).not.toContain('updateUserById');
  });

  test('it still returns the current role so the client keeps working', () => {
    expect(src).toContain('role: currentProfile?.role');
  });
});
