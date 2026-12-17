import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const src = readFileSync('src/lib/mfa-server.ts', 'utf8');

describe('admin MFA factor cache', () => {
  test('a negative answer is never cached', () => {
    // The dangerous direction: an admin who just enrolled a factor must not be
    // read as "no factor" from cache and slip through on an aal1 session.
    expect(src).toContain('if (has) factorCache.set(userId, { has, at: Date.now() });');
    // The set must be guarded by the positive answer, never unconditional.
    expect(src).not.toContain('\n  factorCache.set(userId');
  });

  test('the cache is keyed by the user, and the factor list is per user', () => {
    expect(src).toContain('const factorCache = new Map<string, { has: boolean; at: number }>();');
    expect(src).toContain('listFactors({ userId })');
  });

  test('an unreadable factor list is still fail-closed', () => {
    expect(src).toContain("if (has === null) return 'unknown';");
    expect(src).toContain("if (factorState === 'unknown')");
  });
});
