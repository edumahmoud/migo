import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * Admin only. Counters for the downloads section plus the web-app (PWA) rows.
 * ?summary=1 returns just the counters (used by the dashboard card).
 * apk.clicks = tracked APK downloads (one per visitor per day per source, bots ignored).
 * apk.bySource = the same count split into the download site and the app.
 * apk.installs = Android apps that opened (devices registry). pwa = installed web apps, iOS is a subset of PWA.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const summary = new URL(request.url).searchParams.get('summary') === '1';
  // Every figure the section shows follows the chosen period. days=0 means "since the start",
  // which is the only way an all-time number is asked for, so it can never be mixed into a period.
  const daysRaw = new URL(request.url).searchParams.get('days');
  const days = daysRaw === null ? 30 : Math.max(0, Math.min(3650, parseInt(daysRaw, 10) || 0));
  const periodStart = days > 0 ? new Date(Date.now() - days * 24 * 3600_000).toISOString() : null;
  const since24 = new Date(Date.now() - 24 * 3600_000).toISOString();
  const cnt = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;

  const [clicks, clicks24, installs, installs24, pwa, pwa24, ios, siteClicks, appClicks] = await Promise.all([
    cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'site').eq('os', 'Android')),
    cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'site').eq('os', 'Android').gte('created_at', since24)),
    cnt(supabaseServer.from('app_devices').select('device_id', { count: 'exact', head: true })),
    cnt(supabaseServer.from('app_devices').select('device_id', { count: 'exact', head: true }).gte('last_seen', since24)),
    cnt(supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true })),
    cnt(supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true }).gte('last_seen', since24)),
    cnt(supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true }).eq('os', 'iOS')),
    cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'site').eq('os', 'Android')),
    cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'app')),
  ]);
  // Creation dates behind the four counters, so each card can draw its own trend line
  // from the same rows the figure counts. Bounded like the counts themselves.
  const dateRows = async (q: PromiseLike<{ data: Record<string, string>[] | null }>, col: string) =>
    ((await q).data ?? []).map((r) => r[col]).filter(Boolean);
  const [clickDates, installDates, pwaDates, pwaIosDates] = await Promise.all([
    dateRows(supabaseServer.from('download_events').select('created_at').eq('kind', 'apk').eq('source', 'site').eq('os', 'Android').order('created_at', { ascending: false }).limit(20000), 'created_at'),
    dateRows(supabaseServer.from('app_devices').select('first_seen').order('first_seen', { ascending: false }).limit(20000), 'first_seen'),
    dateRows(supabaseServer.from('web_installs').select('first_seen').order('first_seen', { ascending: false }).limit(20000), 'first_seen'),
    dateRows(supabaseServer.from('web_installs').select('first_seen').eq('os', 'iOS').order('first_seen', { ascending: false }).limit(20000), 'first_seen'),
  ]);
  // The period the caller asked for, counted the same way as the all-time numbers above.
  const [pClicks, pSite, pApp, pDevicesOpened, pPwa, pIos] = periodStart
    ? await Promise.all([
        cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'site').eq('os', 'Android').gte('created_at', periodStart)),
        cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'site').eq('os', 'Android').gte('created_at', periodStart)),
        cnt(supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'app').gte('created_at', periodStart)),
        cnt(supabaseServer.from('app_devices').select('device_id', { count: 'exact', head: true }).gte('last_seen', periodStart)),
        cnt(supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true }).gte('first_seen', periodStart)),
        cnt(supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true }).eq('os', 'iOS').gte('first_seen', periodStart)),
      ])
    : [clicks, siteClicks, appClicks, installs, pwa, ios];
  const counters = {
    apk: { clicks, clicks24, installs, installs24, bySource: { site: siteClicks, app: appClicks } },
    pwa: { total: pwa, active24: pwa24, ios },
    series: { clicks: clickDates, installs: installDates, pwa: pwaDates, pwaIos: pwaIosDates },
    days,
    period: {
      apkClicks: pClicks,
      apkBySource: { site: pSite, app: pApp },
      devicesOpened: pDevicesOpened,
      pwaInstalls: pPwa,
      pwaIos: pIos,
    },
  };
  if (summary) return NextResponse.json({ success: true, ...counters });

  const { data: rows, error } = await supabaseServer
    .from('web_installs')
    .select('install_id, first_seen, last_seen, launches, os, browser, ip, country, region, city, user_id')
    .order('last_seen', { ascending: false })
    .limit(500);
  if (error) console.error('[downloads]', error.message);
  const userIds = [...new Set((rows ?? []).map((r: { user_id: string | null }) => r.user_id).filter(Boolean) as string[])];
  const { data: us } = userIds.length
    ? await supabaseServer.from('users').select('id, full_name:name, email').in('id', userIds)
    : { data: [] as { id: string; full_name: string; email: string }[] };
  const byId = new Map((us ?? []).map((u: { id: string; full_name: string; email: string }) => [u.id, u]));
  const pwaRows = (rows ?? []).map((r: { user_id: string | null }) => ({ ...r, user: r.user_id ? byId.get(r.user_id) ?? null : null }));
  return NextResponse.json({ success: true, ...counters, pwaRows });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
