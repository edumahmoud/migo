import { NextRequest, NextResponse, after } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { normalizePlace, normalizePlatform, sanitizePath, visitDedupeSource } from '@/lib/visits';
import { clientIpFromHeaders, visitDedupeHash, visitorHashFromRequest } from '@/lib/visits-server';

/**
 * POST /api/visits — one page visit, from the site or from the app.
 *
 * Fire-and-forget by design: it always answers 204 immediately and writes the
 * row after the response is sent (`after`), so counting a visit can never slow a
 * page down or show the visitor an error. Every failure is swallowed for the same
 * reason; the only thing a bad request costs is a visit that is not counted.
 *
 * What a row holds — and nothing else:
 *   when (ts), the path, the platform, the country and the city.
 *   `dedupe_key` is a hash so the same visitor is not counted twice in the same
 *   hour; it carries no readable identifier, and the salt behind it rotates daily.
 *
 * The browser sends only the path and the platform. Anything else it might send
 * is ignored on purpose: the visitor hash is built here from the request itself,
 * so a client cannot claim to be a different visitor.
 */

const RETENTION_DAYS = 30;
/** Roughly one request in two hundred also clears rows past the retention window. */
const PURGE_CHANCE = 1 / 200;

export async function POST(request: NextRequest) {
  const noContent = new NextResponse(null, { status: 204 });

  try {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 120, windowMs: 60_000, scope: 'visits' });
    if (!rl.allowed) return noContent;

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const path = sanitizePath(body?.path);
    if (!path) return noContent;

    const at = new Date();
    const platform = normalizePlatform(body?.platform) ?? 'web';
    const headers = request.headers;

    const visitorHash = visitorHashFromRequest({
      ip: clientIpFromHeaders(headers),
      userAgent: headers.get('user-agent'),
      at,
    });

    const row = {
      ts: at.toISOString(),
      path,
      platform,
      country: normalizePlace(headers.get('x-vercel-ip-country')),
      city: normalizePlace(headers.get('x-vercel-ip-city')),
      dedupe_key: visitDedupeHash(visitDedupeSource({ platform, path, visitorHash, at })),
    };

    after(async () => {
      const { error } = await supabaseServer.from('page_visits').insert(row);
      // 23505 = the unique dedupe key: this visitor already counted for this
      // path in this hour. That is the normal case, not an error.
      if (error && error.code !== '23505') {
        console.error('[visits] insert failed:', error.code, error.message);
      }
      if (Math.random() < PURGE_CHANCE) {
        const { error: purgeErr } = await supabaseServer.rpc('visits_purge', { p_days: RETENTION_DAYS });
        if (purgeErr) console.error('[visits] purge failed:', purgeErr.message);
      }
    });

    return noContent;
  } catch {
    return noContent;
  }
}
