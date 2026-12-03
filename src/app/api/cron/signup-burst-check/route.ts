import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { raiseOpsAlert } from '@/lib/ops-alert';

/**
 * GET /api/cron/signup-burst-check
 *
 * Called by the uptime GitHub workflow (every ~30 min, best effort).
 * Counts accounts created in the last 15 minutes; on a suspicious burst
 * (>= 15) raises an ops alert for the superadmin (in-app + Telegram).
 * raiseOpsAlert dedups to at most one alert per issue per hour.
 *
 * Intentionally unauthenticated: it returns nothing sensitive and the
 * worst abuse is a users-table count query. Never throws.
 */
export const dynamic = 'force-dynamic';

const WINDOW_MINUTES = 15;
const BURST_THRESHOLD = 15;

export async function GET() {
  try {
    const since = new Date(Date.now() - WINDOW_MINUTES * 60 * 1000).toISOString();
    const { count, error } = await supabaseServer
      .from('users')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', since);
    if (error) {
      console.error('[signup-burst-check] count failed:', error.message);
      return NextResponse.json({ ok: true });
    }
    const recent = count ?? 0;
    if (recent >= BURST_THRESHOLD) {
      await raiseOpsAlert(
        'security',
        'signup_burst',
        `محاولات إنشاء حسابات متسارعة: ${recent} حساب خلال ${WINDOW_MINUTES} دقيقة.`
      );
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error('[signup-burst-check] failed', e instanceof Error ? e.message : e);
    return NextResponse.json({ ok: true });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
