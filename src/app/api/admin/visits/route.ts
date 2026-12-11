import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { cairoDayStart } from '@/lib/visits';
import { getDownloadStats } from '@/lib/github-downloads';

/**
 * GET /api/admin/visits — the numbers behind the admin's visits card.
 *
 * `today` counts the Cairo day that is running now (what an admin means by
 * "today"); `week` is the trailing seven days used for the place lists. The
 * aggregation runs in Postgres (`visits_summary`), so the response stays small
 * however many visits there are.
 *
 * `downloads` comes from the public GitHub releases of the download site's APK
 * repo. GitHub counts downloads, not people.
 */

type Summary = {
  total: number;
  by_platform: Record<string, number>;
  by_site: Record<string, number>;
  countries: { name: string; count: number }[];
  cities: { name: string; count: number }[];
};

const EMPTY: Summary = { total: 0, by_platform: {}, by_site: {}, countries: [], cities: [] };

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const todayStart = cairoDayStart();
  const weekStart = new Date(Date.now() - 7 * 24 * 3600_000);

  const [today, week, downloads] = await Promise.all([
    supabaseServer.rpc('visits_summary', { p_since: todayStart.toISOString() }),
    supabaseServer.rpc('visits_summary', { p_since: weekStart.toISOString() }),
    getDownloadStats(),
  ]);

  if (today.error) console.error('[admin/visits] today:', today.error.message);
  if (week.error) console.error('[admin/visits] week:', week.error.message);

  return NextResponse.json({
    success: true,
    today_since: todayStart.toISOString(),
    today: (today.data as Summary | null) ?? EMPTY,
    week: (week.data as Summary | null) ?? EMPTY,
    // null when GitHub could not be read; the card shows a dash, not a guess.
    downloads,
  });
}
