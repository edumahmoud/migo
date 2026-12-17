import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { API_ERRORS, apiErrorMessage } from '@/lib/api-errors';

/**
 * Server errors are Arabic (فصحى) and carry a stable code, because the server has
 * no locale signal: the client keeps its locale in localStorage only.
 */

const arabic = /[\u0600-\u06FF]/;
const latin = /[A-Za-z]{3}/;

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (entry === 'route.ts') out.push(p);
  }
  return out;
}

/**
 * Responses no person reads: cron and payment-gateway webhooks. One existing test
 * pins the exact text of the payout webhook's 401, and no human sees either.
 */
const MACHINE_FACING = new Set([
  'src/app/api/payout/webhook/route.ts',
  'src/app/api/payout/paymob-callback/route.ts',
  'src/app/api/payout/auto-sweep/route.ts',
  'src/app/api/cron/refund-reconcile/route.ts',
  'src/app/api/cron/reconcile-pending-orders/route.ts',
  'src/app/api/manifest/route.ts',
]);

describe('API_ERRORS', () => {
  test('every message is Arabic', () => {
    const bad = Object.entries(API_ERRORS).filter(([, m]) => !arabic.test(m));
    expect(bad).toEqual([]);
  });

  test('no message leaks English prose', () => {
    // Technical tokens stay Latin on purpose: a product name, a file format, or a
    // field name a developer has to type is clearer untranslated.
    const allowed = /Paymob|SCORM|JPEG|PNG|GIF|WebP|RLS|OAuth|Google Forms|action|content_html|duration_seconds|estimated_minutes|isPaused|objectives|ordered_unit_ids|pass_threshold|tags|subject_id|title|userId|message|sessionId|studentId|teacherId|recipientId|view|complete|reset/g;
    const bad = Object.entries(API_ERRORS).filter(([, m]) => latin.test(m.replace(allowed, '')));
    expect(bad).toEqual([]);
  });

  test('lookup by code returns the same text', () => {
    for (const [code, text] of Object.entries(API_ERRORS)) {
      expect(apiErrorMessage(code as keyof typeof API_ERRORS)).toBe(text);
    }
  });
});

describe('every API route', () => {
  const files = routeFiles('src/app/api');

  test('has no English prose left in an error body', () => {
    const offenders: string[] = [];
    for (const f of files) {
      if (MACHINE_FACING.has(f)) continue;
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/error: '([^'\n]+)'/g)) {
        const value = m[1];
        if (arabic.test(value)) continue;
        // snake_case values are machine codes, not prose for a reader.
        if (/^[a-z0-9_]+$/.test(value)) continue;
        // A deployment diagnostic names the variable a deployer has to set.
        if (/SUPABASE|Supabase/.test(value)) continue;
        if (latin.test(value)) offenders.push(`${f}: ${value}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('every code a route uses exists in the map', () => {
    const missing: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/API_ERRORS\.(\w+)/g)) {
        if (!(m[1] in API_ERRORS)) missing.push(`${f}: ${m[1]}`);
      }
    }
    expect(missing).toEqual([]);
  });

  test('every mapped error body carries its code', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/error: API_ERRORS\.(\w+)/g)) {
        const around = src.slice(Math.max(0, m.index! - 200), m.index! + 200);
        if (!around.includes("code: '")) offenders.push(`${f}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
