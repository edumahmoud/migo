import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';

/**
 * The app must never reload itself because a new deploy landed. A regression
 * here takes the page away from whoever is using it, so the guard is on the
 * source: exactly one reload call, and it is the one the person taps.
 */
const src = readFileSync(new URL('../deploy-refresher.tsx', import.meta.url), 'utf8');
const code = src.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('*') && !t.startsWith('//') && !t.startsWith('/*');
}).join('\n');
const reloadLines = code.split('\n').filter((l) => l.includes('location.reload()'));

describe('deploy-refresher', () => {
  it('has exactly one reload call', () => {
    expect(reloadLines.length).toBe(1);
  });

  it('the only reload is the one the user taps', () => {
    expect(reloadLines[0]).toContain('onClick');
  });

  it('the version poll never reloads by itself', () => {
    // The poll body ends at the catch that retries; nothing in it may reload.
    const poll = code.slice(code.indexOf('const check = async'), code.indexOf('void check();'));
    expect(poll).not.toContain('reload');
  });

  it('a newer version only raises a hint', () => {
    expect(src).toContain('setUpdateAvailable(true)');
  });
});
