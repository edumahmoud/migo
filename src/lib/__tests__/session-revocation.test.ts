import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const HELPERS = readFileSync('src/lib/auth-helpers.ts', 'utf8');
const ROUTE = readFileSync('src/app/api/admin/users/[id]/sign-out-all/route.ts', 'utf8');
const MIGRATION = readFileSync('supabase/migrations/v261_users_sessions_revoked_at.sql', 'utf8');

describe('sign out of every device is enforced on the server', () => {
  test('the auth check reads the revocation stamp and the token issue time', () => {
    expect(HELPERS).toContain('sessions_revoked_at');
    expect(HELPERS).toContain('tokenIssuedAtSeconds');
    expect(HELPERS).toContain('issuedAt * 1000 < new Date(revokedAt).getTime()');
    expect(HELPERS).toContain("status: 401");
  });

  test('sign-out itself stays reachable so a revoked session can clear itself', () => {
    expect(HELPERS).toContain('isBanExemptPath(request)');
  });

  test('the route stamps the column and drops the cached role', () => {
    expect(ROUTE).toContain('sessions_revoked_at');
    expect(ROUTE).toContain('forgetUserAuthCache');
    expect(ROUTE).toContain('admin_sign_out_all');
  });

  test('the migration adds the column without a default', () => {
    expect(MIGRATION).toContain('ADD COLUMN IF NOT EXISTS sessions_revoked_at');
  });
});
