// =====================================================
// Every /api/admin route carries its own check.
//
// The proxy's gate only answers "may this person be on the admin side at all". Now that it lets
// supervisors through, the per-route check is the thing that decides what they may do, so no
// handler under /api/admin may rely on the gate alone. This reads the route files and fails when a
// handler has neither a guard call of its own nor a documented reason to be exempt.
// =====================================================

import { describe, it, expect } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'src/app/api/admin';
const GUARDS = ['requireCapability', 'requireAdmin', 'requireSuperAdmin', 'requireTeacher', 'requireStudent', 'requireAgent'];
const METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];

/** Handlers that are deliberately without a guard call, each with the reason it is safe. */
const EXEMPT: Record<string, string> = {
  // The permissions route is itself the check: it resolves the role and refuses anyone who is not
  // on the admin side, which the tests in its own folder pin down.
  'my-permissions/route.ts GET': 'resolves the role itself and refuses non-admin-side users',
  // A public boolean flag with no private data, by design (see the route's own comment).
  'teacher-visibility/route.ts GET': 'public flag, no private data',
  // Delegates straight to POST, which calls requireAdmin.
  'backfill-financial-ledger/route.ts GET': 'delegates to POST, which requires admin',
  // These three check the role inline against the users table instead of through the helpers.
  'ban-user/route.ts POST': 'checks the requester role inline before acting',
  'apply-rls-fix/route.ts POST': 'checks the requester role inline before acting',
  'fix-rls/route.ts POST': 'checks the requester role inline before acting',
  // One-off promotion of an existing user, guarded by a server-held secret of at least 32
  // characters compared in constant time, and refused the moment a superadmin exists
  // (src/lib/auth/bootstrap-superadmin.ts, covered by its own tests).
  'bootstrap-superadmin/route.ts POST': 'needs the server secret and refuses once a superadmin exists',
};

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (name === 'route.ts') out.push(p);
  }
  return out;
}

function handlersOf(text: string): Array<{ method: string; body: string }> {
  const out: Array<{ method: string; body: string }> = [];
  const re = /export\s+(?:async\s+)?function\s+(\w+)/g;
  const marks: Array<{ method: string; at: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (METHODS.includes(m[1].toUpperCase())) marks.push({ method: m[1].toUpperCase(), at: m.index });
  }
  for (let i = 0; i < marks.length; i++) {
    const end = i + 1 < marks.length ? marks[i + 1].at : text.length;
    out.push({ method: marks[i].method, body: text.slice(marks[i].at, end) });
  }
  return out;
}

describe('every admin route handler carries a guard', () => {
  const files = routeFiles(ROOT);

  it('finds the routes to check', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('has no handler that relies on the proxy gate alone', () => {
    const unguarded: string[] = [];
    for (const file of files) {
      const rel = file.replace(ROOT + '/', '');
      const text = readFileSync(file, 'utf8');
      for (const { method, body } of handlersOf(text)) {
        if (EXEMPT[`${rel} ${method}`]) continue;
        const guarded = GUARDS.some((g) => new RegExp(`\\b${g}\\s*\\(`).test(body))
          || /\.role\s*[!=]==?\s*'(admin|superadmin|supervisor)'/.test(body)
          || /role\s*!==\s*'admin'/.test(body);
        if (!guarded) unguarded.push(`${rel} ${method}`);
      }
    }
    expect(unguarded).toEqual([]);
  });

  it('keeps every exemption pointing at a file that still exists', () => {
    for (const key of Object.keys(EXEMPT)) {
      const rel = key.split(' ')[0];
      expect(files.some((f) => f.endsWith(rel))).toBe(true);
    }
  });
});
