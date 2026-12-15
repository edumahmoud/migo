import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { NextRequest } from 'next/server';

/**
 * The download counter, verified without touching production: the route handler runs against a
 * stubbed Supabase client, so every assertion is about what the deployed code would write, and no
 * download_events row is created anywhere.
 *
 * A row is written per visitor per day per source; bots, prefetch and HEAD requests write nothing;
 * only site + Android is what the admin card counts (see download-track.ts).
 */

type Upsert = { table: string; payload: Record<string, unknown>; options?: Record<string, unknown> };
const upserts: Upsert[] = [];
let allowRate = true;

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    from: (table: string) => ({
      upsert: async (payload: Record<string, unknown>, options?: Record<string, unknown>) => {
        upserts.push({ table, payload, options });
        return { error: null };
      },
    }),
  },
}));
mock.module('@/lib/audit-context', () => ({ clientIp: () => '203.0.113.7' }));
mock.module('@/lib/api-security', () => ({ checkRateLimit: () => ({ allowed: allowRate }) }));

const { GET } = await import('@/app/download/apk/route');

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 13; SM-A536B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const BOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

function req(query = '?src=site', headers: Record<string, string> = {}, method = 'GET') {
  return new NextRequest(`https://attendo-lms.vercel.app/download/apk${query}`, {
    method,
    headers: { 'user-agent': ANDROID_UA, 'x-vercel-ip-country': 'EG', ...headers },
  });
}

beforeEach(() => {
  upserts.length = 0;
  allowRate = true;
});

describe('the tracked APK link', () => {
  test('counts one site download from an Android phone and redirects to the file', async () => {
    const res = await GET(req());
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe(
      'https://github.com/edumahmoud/attendo-releases/releases/latest/download/AttenDo.apk',
    );
    expect(upserts).toHaveLength(1);
    const [row] = upserts;
    expect(row.table).toBe('download_events');
    expect(row.payload).toMatchObject({ kind: 'apk', source: 'site', os: 'Android', country: 'EG' });
    expect(String(row.payload.day)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(String(row.payload.visitor)).toMatch(/^[a-f0-9]{32}$/);
    // Dedupe is the database's job: one row per visitor per day per source.
    expect(row.options).toMatchObject({ onConflict: 'kind,day,visitor,source', ignoreDuplicates: true });
  });

  test('splits the app update button into its own source', async () => {
    await GET(req('?src=app'));
    expect(upserts[0].payload).toMatchObject({ source: 'app' });
  });

  test('an unknown src falls back to the site', async () => {
    await GET(req('?src=newsletter'));
    expect(upserts[0].payload).toMatchObject({ source: 'site' });
  });

  test('a bot writes nothing but still gets the file', async () => {
    const res = await GET(req('?src=site', { 'user-agent': BOT_UA }));
    expect(res.status).toBe(302);
    expect(upserts).toHaveLength(0);
  });

  test('a prefetch and a HEAD write nothing', async () => {
    await GET(req('?src=site', { purpose: 'prefetch' }));
    await GET(req('?src=site', {}, 'HEAD'));
    expect(upserts).toHaveLength(0);
  });

  test('the same browser counts once: the visitor is its cookie, not its address', async () => {
    const first = await GET(req());
    const cookie = first.cookies.get('attendo_dl')?.value ?? '';
    expect(cookie).toMatch(/^[a-f0-9]{32}$/);
    await GET(req('?src=site', { cookie: `attendo_dl=${cookie}` }));
    expect(upserts).toHaveLength(2);
    expect(upserts[0].payload.visitor).toBe(upserts[1].payload.visitor);
  });

  test('the visitor hash is not the cookie itself', async () => {
    const res = await GET(req());
    const cookie = res.cookies.get('attendo_dl')?.value ?? '';
    expect(upserts[0].payload.visitor).not.toBe(cookie);
  });

  test('a refused rate limit skips the row and still serves the file', async () => {
    allowRate = false;
    const res = await GET(req());
    expect(res.status).toBe(302);
    expect(upserts).toHaveLength(0);
  });
});
