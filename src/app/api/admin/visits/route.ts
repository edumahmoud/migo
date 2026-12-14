import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

import { normalizePeriod, periodWindow } from '@/lib/visit-periods';
import { getDownloadStats } from '@/lib/github-downloads';

/** The APK counter we own: one row per visitor per day per source. */
async function downloadCounts(since: Date | null, until: Date | null = null) {
  const base = () => {
    let q = supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk').eq('source', 'site').eq('os', 'Android');
    if (since) q = q.gte('created_at', since.toISOString());
    if (until) q = q.lt('created_at', until.toISOString());
    return q;
  };
  const one = async (source?: 'site' | 'app') => {
    const q = source ? base().eq('source', source) : base();
    return (await q).count ?? 0;
  };
  const [total, site, app] = await Promise.all([one(), one('site'), one('app')]);
  return { total, site, app };
}

/**
 * GET /api/admin/visits — the numbers behind the admin's visits card.
 *
 * `?period=day|month|year` picks the window: today, this calendar month or this
 * calendar year in Cairo. The window before it, of exactly the same length, comes
 * back as `previous` so the cards can show a real change. `series` is one count
 * per Cairo day for the chart.
 *
 * `downloads` is our own counter: every tracked APK download, split into the
 * download site and the app. `github` is the public release's own count, kept as
 * a reference line — GitHub counts file downloads, not people, and it also sees
 * downloads our counter never does.
 */

type Summary = {
  total: number;
  raw_total: number;
  filtered_total: number;
  by_platform: Record<string, number>;
  by_site: Record<string, number>;
  countries: { name: string; count: number }[];
  cities: { name: string; count: number }[];
};

const EMPTY: Summary = { total: 0, raw_total: 0, filtered_total: 0, by_platform: {}, by_site: {}, countries: [], cities: [] };

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const params = new URL(request.url).searchParams;
  const period = normalizePeriod(params.get('period'));
  // A custom range arrives as two Cairo dates; anything unusable falls back to the
  // last seven days inside periodWindow, so the screen never goes blank on a typo.
  const { start, end, previousStart } = periodWindow(period, new Date(), {
    from: params.get('from'),
    to: params.get('to'),
  });

  const [current, previous, series, seriesSplit, github, downloadsNow, downloadsBefore, downloadsAll] = await Promise.all([
    // Both bounds: the country and city lists have to describe this window and nothing
    // outside it, so their numbers reconcile with the period total on the same screen.
    supabaseServer.rpc('visits_summary', { p_since: start.toISOString(), p_until: end.toISOString() }),
    // The previous window ends where the current one starts, or it would count the
    // current visits twice and every change would read 0%.
    supabaseServer.rpc('visits_summary', { p_since: previousStart.toISOString(), p_until: start.toISOString() }),
    supabaseServer.rpc('visits_series', { p_since: start.toISOString(), p_until: end.toISOString() }),
    supabaseServer.rpc('visits_series_split', { p_since: start.toISOString(), p_until: end.toISOString() }),
    getDownloadStats(),
    downloadCounts(start),
    downloadCounts(previousStart, start),
    // Every tracked download, for the small line under the period number.
    downloadCounts(null),
  ]);

  // Downloads per Cairo day, for the card's own sparkline.
  const { data: downloadRows } = await supabaseServer
    .from('download_events')
    .select('created_at')
    .eq('kind', 'apk')
    .eq('source', 'site')
    .eq('os', 'Android')
    .gte('created_at', start.toISOString())
    .lt('created_at', end.toISOString());
  const dayKey = (iso: string) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
  const downloadDays = new Map<string, number>();
  for (const row of (downloadRows ?? []) as Array<{ created_at: string }>) {
    const key = dayKey(row.created_at);
    downloadDays.set(key, (downloadDays.get(key) ?? 0) + 1);
  }
  const downloadsSeries = ((seriesSplit.data as Array<{ day: string }> | null) ?? []).map((row) => ({
    day: row.day,
    downloads: downloadDays.get(String(row.day).slice(0, 10)) ?? 0,
  }));

  if (current.error) console.error('[admin/visits] current:', current.error.message);
  if (previous.error) console.error('[admin/visits] previous:', previous.error.message);
  if (series.error) console.error('[admin/visits] series:', series.error.message);
  if (seriesSplit.error) console.error('[admin/visits] series split:', seriesSplit.error.message);

  const prevSummary = (previous.data as Summary | null) ?? EMPTY;

  // The two app channels, counted from the tables that actually hold them, over the
  // same window as everything else. Each number keeps the meaning it has: a download
  // is a tracked APK download, a device that opened is one row in app_devices that was
  // last seen inside the window, and an install is one row in web_installs first seen
  // inside it. Nothing here is a launch count, because nothing records launches.
  const [devicesOpened, devicesAll, pwaInstalls, pwaAll, iosInstalls, iosAll] = await Promise.all([
    supabaseServer.from('app_devices').select('device_id', { count: 'exact', head: true })
      .gte('last_seen', start.toISOString()).lt('last_seen', end.toISOString()),
    supabaseServer.from('app_devices').select('device_id', { count: 'exact', head: true }),
    supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true })
      .gte('first_seen', start.toISOString()).lt('first_seen', end.toISOString()),
    supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true }),
    supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true })
      .eq('os', 'iOS').gte('first_seen', start.toISOString()).lt('first_seen', end.toISOString()),
    supabaseServer.from('web_installs').select('install_id', { count: 'exact', head: true }).eq('os', 'iOS'),
  ]);
  const channels = {
    apk: {
      downloads: downloadsNow.total,
      downloads_site: downloadsNow.site,
      downloads_app: downloadsNow.app,
      devices_opened: devicesOpened.count ?? 0,
      devices_all_time: devicesAll.count ?? 0,
    },
    pwa: {
      installs: pwaInstalls.count ?? 0,
      installs_all_time: pwaAll.count ?? 0,
      ios_installs: iosInstalls.count ?? 0,
      ios_installs_all_time: iosAll.count ?? 0,
    },
    // There is no iOS app in the stores, so iOS is the PWA on iOS Safari, not a channel
    // of its own. The screen says so rather than showing a bare zero.
    ios_has_app: false,
  };

  return NextResponse.json({
    success: true,
    period,
    since: start.toISOString(),
    until: end.toISOString(),
    // The Cairo dates the window covers, so the screen can say which range it is showing.
    range_from: new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(start.getTime() + 12 * 3_600_000)),
    range_to: new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(end.getTime() - 12 * 3_600_000)),
    previous_since: previousStart.toISOString(),
    // `today` and `week` stay for the dashboard card that already reads them.
    today: (current.data as Summary | null) ?? EMPTY,
    week: (current.data as Summary | null) ?? EMPTY,
    current: (current.data as Summary | null) ?? EMPTY,
    previous: prevSummary,
    series: (series.data as { day: string; visits: number }[] | null) ?? [],
    // One series per card, so each card can draw its own sparkline.
    series_split: (seriesSplit.data as { day: string; visits: number; web: number; app: number; download_site: number }[] | null) ?? [],
    downloads_series: downloadsSeries,
    // `total` is the selected period, not all time: the change beside it
    // compares two windows of the same length, so the number and the
    // percentage have to be about the same thing. `all_time` is the lifetime
    // count, shown under the card.
    downloads: { ...downloadsNow, last24: downloadsNow.total, previous_total: downloadsBefore.total, all_time: downloadsAll.total },
    channels,
    github,
  });
}
