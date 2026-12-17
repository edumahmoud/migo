import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'fs';
import { API_ERRORS, apiErrorMessage } from '@/lib/api-errors';

/**
 * Server errors are Arabic (فصحى) and carry a stable code, because the server has
 * no locale signal: the client keeps its locale in localStorage only.
 */

const arabic = /[\u0600-\u06FF]/;
const latin = /[A-Za-z]{3}/;

describe('API_ERRORS', () => {
  test('every message is Arabic', () => {
    const bad = Object.entries(API_ERRORS).filter(([, m]) => !arabic.test(m));
    expect(bad).toEqual([]);
  });

  test('no message leaks English prose', () => {
    // Technical tokens stay Latin on purpose: a product name, a file format, or a
    // field name a developer has to type is clearer untranslated.
    const allowed = /Paymob|SCORM|JPEG|PNG|GIF|WebP|RLS|action|content_html|duration_seconds|estimated_minutes|objectives|ordered_unit_ids|pass_threshold|tags|subject_id|title|view|complete|reset/g;
    const bad = Object.entries(API_ERRORS).filter(([, m]) => latin.test(m.replace(allowed, '')));
    expect(bad).toEqual([]);
  });

  test('lookup by code returns the same text', () => {
    for (const [code, text] of Object.entries(API_ERRORS)) {
      expect(apiErrorMessage(code as keyof typeof API_ERRORS)).toBe(text);
    }
  });
});

describe('lessons and lesson-units routes', () => {
  const files = [
    'src/app/api/lessons/route.ts',
    'src/app/api/lessons/[id]/route.ts',
    'src/app/api/lessons/[id]/notes/route.ts',
    'src/app/api/lessons/[id]/bookmarks/route.ts',
    'src/app/api/lessons/[id]/progress/route.ts',
    'src/app/api/lessons/[id]/publish/route.ts',
    'src/app/api/lessons/progress/route.ts',
    'src/app/api/lessons/upload-image/route.ts',
    'src/app/api/lesson-units/route.ts',
    'src/app/api/lesson-units/[id]/route.ts',
    'src/app/api/lesson-units/reorder/route.ts',
    'src/app/api/chat/route.ts',
    'src/app/api/chat/setup/route.ts',
    'src/app/api/payment/webhook/route.ts',
    'src/app/api/quizzes/route.ts',
    'src/app/api/admin/app-devices/route.ts',
    'src/app/api/admin/apply-rls-fix/route.ts',
    'src/app/api/admin/fix-rls/route.ts',
    'src/app/api/admin/orders/[id]/diagnose/route.ts',
    'src/app/api/admin/payment-gateways/[id]/diagnose-payment/route.ts',
    'src/app/api/admin/payment-gateways/[id]/probe-intention/route.ts',
    'src/app/api/admin/platform-announcements/route.ts',
    'src/app/api/admin/platform-announcements/upload-image/route.ts',
    'src/app/api/scorm/export/route.ts',
    'src/app/api/scorm/launch/route.ts',
    'src/app/api/scorm/library/link/route.ts',
    'src/app/api/scorm/library/route.ts',
    'src/app/api/scorm/library/unlink/route.ts',
    'src/app/api/scorm/list/route.ts',
    'src/app/api/scorm/packages/route.ts',
    'src/app/api/scorm/track/route.ts',
  ];

  test('no English error literal survives', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/error: '([^'\n]+)'/g)) {
        if (arabic.test(m[1])) continue;
        // snake_case values are already machine codes, not prose for a reader.
        if (/^[a-z0-9_]+$/.test(m[1])) continue;
        // Deployment diagnostics name an environment variable a deployer has to set;
        // translating the name would only hide it.
        if (/SUPABASE|Supabase/.test(m[1])) continue;
        if (latin.test(m[1])) offenders.push(`${f}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('every error body carries a code', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = readFileSync(f, 'utf8');
      for (const m of src.matchAll(/error: API_ERRORS\.(\w+)/g)) {
        const line = src.slice(Math.max(0, m.index! - 200), m.index! + 200);
        if (!line.includes("code: '")) offenders.push(`${f}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
