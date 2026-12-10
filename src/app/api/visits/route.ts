import { NextRequest, NextResponse, after } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { normalizePlace, normalizePlatform, sanitizePath, visitDedupeKey } from '@/lib/visits';
import { clientIpFromHeaders, visitorHashFromRequest } from '@/lib/visits-server';

/**
 * POST /api/visits — one page visit, from the site or from the app.
 *
 * Fire-and-forget by design: it always answers 204 immediately and writes the
 * row after the response is sent (`after`), so counting a visit can never slow a
 * page down or show the visitor an error. Every failure is swallowed for the same
 * reason; the only thing a bad request costs is a visit that is not counted.
 *
 * What is trusted and what is not:
 *   - `path` and `platform` come from the browser and are validated here.
 *   - `device_id` comes from the browser and is stored for reference only: it is
 *     never part of the dedupe key, so a forged one cannot inflate the count.
 *   - the visitor identity is hashed on the server from the request itself.
 */

const MAX_DEVICE_ID = 64;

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
    const deviceId =
      typeof body?.device_id === 'string' && body.device_id.trim()
        ? body.device_id.trim().slice(0, MAX_DEVICE_ID)
        : null;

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
      region: normalizePlace(headers.get('x-vercel-ip-country-region')),
      city: normalizePlace(headers.get('x-vercel-ip-city')),
      device_id: deviceId,
      visitor_hash: visitorHash,
      user_id: null as string | null,
      dedupe_key: visitDedupeKey({ platform, path, visitorHash, at }),
    };

    // A signed-in visitor is recorded as such, but a missing or expired token is
    // normal here: the visit still counts, anonymously.
    const authHeader = headers.get('authorization') ?? '';
    const token = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';

    after(async () => {
      let userId: string | null = null;
      if (token) {
        try {
          const { data } = await supabaseServer.auth.getUser(token);
          userId = data.user?.id ?? null;
        } catch {
          userId = null;
        }
      }
      const { error } = await supabaseServer
        .from('page_visits')
        .insert({ ...row, user_id: userId });
      // 23505 = the unique dedupe key: this visitor already counted for this
      // path in this hour. That is the normal case, not an error.
      if (error && error.code !== '23505') {
        console.error('[visits] insert failed:', error.code, error.message);
      }
    });

    return noContent;
  } catch {
    return noContent;
  }
}
