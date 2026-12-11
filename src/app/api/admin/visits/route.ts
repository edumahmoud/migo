import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

import { normalizePeriod, periodWindow } from '@/lib/visit-periods';
import { getDownloadStats } from '@/lib/github-downloads';

/** The APK counter we own: one row per visitor per day per source. */
async function downloadCounts(since: Date | null, until: Date | null = null) {
  const base = () => {
    let q = supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk');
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

  const period = normalizePeriod(new URL(request.url).searchParams.get('period'));
  const { start, end, previousStart } = periodWindow(period);

  const [current, previous, series, github, downloadsNow, downloadsBefore, downloadsAll] = await Promise.all([
    supabaseServer.rpc('visits_summary', { p_since: start.toISOString() }),
    // The previous window ends where the current one starts, or it would count the
    // current visits twice and every change would read 0%.
    supabaseServer.rpc('visits_summary', { p_since: previousStart.toISOString(), p_until: start.toISOString() }),
    supabaseServer.rpc('visits_series', { p_since: start.toISOString(), p_until: end.toISOString() }),
    getDownloadStats(),
    downloadCounts(start),
    downloadCounts(previousStart, start),
    // Every tracked download, for the small line under the period number.
    downloadCounts(null),
  ]);

  if (current.error) console.error('[admin/visits] current:', current.error.message);
  if (previous.error) console.error('[admin/visits] previous:', previous.error.message);
  if (series.error) console.error('[admin/visits] series:', series.error.message);

  const prevSummary = (previous.data as Summary | null) ?? EMPTY;

  return NextResponse.json({
    success: true,
    period,
    since: start.toISOString(),
    until: end.toISOString(),
    previous_since: previousStart.toISOString(),
    // `today` and `week` stay for the dashboard card that already reads them.
    today: (current.data as Summary | null) ?? EMPTY,
    week: (current.data as Summary | null) ?? EMPTY,
    current: (current.data as Summary | null) ?? EMPTY,
    previous: prevSummary,
    series: (series.data as { day: string; visits: number }[] | null) ?? [],
    // `total` is the selected period, not all time: the change beside it
    // compares two windows of the same length, so the number and the
    // percentage have to be about the same thing. `all_time` is the lifetime
    // count, shown under the card.
    downloads: { ...downloadsNow, last24: downloadsNow.total, previous_total: downloadsBefore.total, all_time: downloadsAll.total },
    github,
  });
}
