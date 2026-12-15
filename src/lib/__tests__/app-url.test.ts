import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The app lives on Vercel now. A first-party link must never be minted for the old Netlify host,
 * because that host is due to be shut down and every link already sent would point at nothing.
 */
describe('first-party URLs follow the app', () => {
  test('the default base is the current host, without a trailing slash', async () => {
    const { APP_BASE_URL, APP_HOST } = await import('@/lib/app-url');
    expect(APP_BASE_URL.endsWith('/')).toBe(false);
    expect(APP_BASE_URL).toBe(process.env.NEXT_PUBLIC_APP_URL?.replace(/\/+$/, '') || 'https://attendo-lms.vercel.app');
    expect(APP_HOST).not.toContain('://');
  });

  test('no source file mentions the old Netlify host any more', () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) { walk(full); continue; }
        if (!/\.(ts|tsx)$/.test(entry)) continue;
        // The host itself, not the word: the file that explains the move mentions Netlify by name.
        if (full.includes('__tests__')) continue; // this file names the host on purpose
        const oldHost = ['netlify', 'app'].join('.'); // built at runtime so the scan cannot match itself
        if (readFileSync(full, 'utf8').toLowerCase().includes(oldHost)) offenders.push(full);
      }
    };
    walk('src');
    expect(offenders).toEqual([]);
  });
});
