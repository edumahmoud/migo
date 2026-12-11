import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { cairoDayStart } from '@/lib/visits';
import { getDownloadStats } from '@/lib/github-downloads';

/** The APK counter we own: one row per visitor per day per source. */
async function downloadCounts(since: Date | null) {
  const base = () => {
    let q = supabaseServer.from('download_events').select('id', { count: 'exact', head: true }).eq('kind', 'apk');
    if (since) q = q.gte('created_at', since.toISOString());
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
 * `today` counts the Cairo day that is running now (what an admin means by
 * "today"); `week` is the trailing seven days used for the place lists. The
 * aggregation runs in Postgres (`visits_summary`), so the response stays small
 * however many visits there are.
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

  const todayStart = cairoDayStart();
  const weekStart = new Date(Date.now() - 7 * 24 * 3600_000);

  const [today, week, github, downloadsAll, downloads24] = await Promise.all([
    supabaseServer.rpc('visits_summary', { p_since: todayStart.toISOString() }),
    supabaseServer.rpc('visits_summary', { p_since: weekStart.toISOString() }),
    getDownloadStats(),
    downloadCounts(null),
    downloadCounts(new Date(Date.now() - 24 * 3600_000)),
  ]);

  if (today.error) console.error('[admin/visits] today:', today.error.message);
  if (week.error) console.error('[admin/visits] week:', week.error.message);

  return NextResponse.json({
    success: true,
    today_since: todayStart.toISOString(),
    today: (today.data as Summary | null) ?? EMPTY,
    week: (week.data as Summary | null) ?? EMPTY,
    // Our own counter is the number Mahmoud reads; GitHub is only a reference
    // line (null when GitHub could not be read).
    downloads: { ...downloadsAll, last24: downloads24.total },
    github,
  });
}
