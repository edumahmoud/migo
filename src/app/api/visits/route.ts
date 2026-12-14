import { NextRequest, NextResponse, after } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { normalizePlace, normalizePlatform, normalizeSite, sanitizePath, visitDedupeSource } from '@/lib/visits';
import { classifyVisitor, clientAddress } from '@/lib/visitor-filter';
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

/**
 * Origins allowed to post the download beacon. The separate download site is on the paused
 * account and answers 402, so the download runs from this app now and its beacon is same-origin.
 * The old origin stays listed so the beacon still works if that site ever comes back.
 */
const DOWNLOAD_SITE_ORIGINS = new Set<string>([
  // The download site after its move into the new team: the plain name is still held by the
  // paused project, so it serves from the -zeta host now.
  'https://attendo-app-download-zeta.vercel.app',
  'https://attendo-app-download.vercel.app',
  'https://attendo-lms.vercel.app',
]);

function corsHeaders(request: NextRequest): Record<string, string> {
  const origin = request.headers.get('origin') ?? '';
  if (!DOWNLOAD_SITE_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

/** The preflight the download site's beacon sends before its POST. */
export async function OPTIONS(request: NextRequest) {
  return new NextResponse(null, { status: 204, headers: corsHeaders(request) });
}
/** Roughly one request in two hundred also clears rows past the retention window. */
const PURGE_CHANCE = 1 / 200;

export async function POST(request: NextRequest) {
  const cors = corsHeaders(request);
  const noContent = new NextResponse(null, { status: 204, headers: cors });

  try {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 120, windowMs: 60_000, scope: 'visits' });
    if (!rl.allowed) return noContent;

    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const path = sanitizePath(body?.path);
    if (!path) return noContent;

    const at = new Date();
    const platform = normalizePlatform(body?.platform) ?? 'web';
    const site = normalizeSite(body?.site) ?? 'main';
    const headers = request.headers;

    // Real people only: a crawler, a link preview or a datacenter address is
    // recorded but flagged, and the dashboard leaves it out of the numbers.
    const verdict = await classifyVisitor(headers.get('user-agent'), clientAddress(headers));

    const visitorHash = visitorHashFromRequest({
      ip: clientIpFromHeaders(headers),
      userAgent: headers.get('user-agent'),
      at,
    });

    const row = {
      ts: at.toISOString(),
      path,
      platform,
      site,
      filtered: verdict.filtered,
      filter_reason: verdict.reason,
      country: normalizePlace(headers.get('x-vercel-ip-country')),
      city: normalizePlace(headers.get('x-vercel-ip-city')),
      dedupe_key: visitDedupeHash(visitDedupeSource({ platform, path, visitorHash, at, site })),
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
