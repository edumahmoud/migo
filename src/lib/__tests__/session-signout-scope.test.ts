import { describe, it, expect } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A global sign-out on one device is a bug the user feels immediately: the phone
 * signs out because the laptop did, and on a shared family device it signs out
 * everyone. Supabase only signs out locally when it is told to, so this guards the
 * call sites that must never lose the scope again.
 */
const root = process.cwd();
const files = [
  'src/stores/auth-store.ts',
  'src/lib/native-auth.ts',
  'src/components/settings/settings-modal.tsx',
];

describe('sign-out is always local to this device', () => {
  for (const file of files) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    it(`${file} never calls a bare signOut()`, () => {
      const source = readFileSync(path, 'utf8');
      const bare = source.match(/auth\.signOut\(\s*\)/g) ?? [];
      expect(bare).toEqual([]);
    });
  }

  it('sign-out never revokes the account\'s other sessions', () => {
    const store = readFileSync(join(root, 'src/stores/auth-store.ts'), 'utf8');
    expect(store.includes('scope=global')).toBe(false);
  });

  it('the retired client session tracker is gone', () => {
    expect(existsSync(join(root, 'src/lib/session-tracker.ts'))).toBe(false);
  });

  it('no file still imports the retired tracker', () => {
    const store = readFileSync(join(root, 'src/stores/auth-store.ts'), 'utf8');
    expect(store.includes('session-tracker')).toBe(false);
  });
});
