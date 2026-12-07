// =====================================================
// The client reads users through users_safe, never the table.
// =====================================================
// public.users keeps email and phone in a table grant that the browser client
// inherits, so any signed-in account could read the whole directory's contacts.
// v244 moves the client to the users_safe view (own row, admins, related users,
// and whoever published the column). This test fails if a component or store
// goes back to selecting from the table.

import { describe, test, expect } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

const ROOTS = ['src/components', 'src/stores', 'src/hooks'];

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe('users contact columns', () => {
  test('no client file selects from public.users', () => {
    const offenders: string[] = [];
    for (const root of ROOTS) {
      for (const file of walk(root)) {
        const source = readFileSync(file, 'utf8');
        // Reads must go through the view; writes (update/insert) stay on the table.
        const reads = source.match(/from\('users'\)\s*\n?\s*\.select\(/g) ?? [];
        const inline = source.match(/from\('users'\)\.select\(/g) ?? [];
        if (reads.length + inline.length > 0) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
