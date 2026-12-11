import { NextRequest, NextResponse } from 'next/server';
import { createHash, randomBytes } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { clientIp } from '@/lib/audit-context';
import { checkRateLimit } from '@/lib/api-security';
import { isBot, parseOs, geoVal, normalizeDownloadSource } from '@/lib/download-track';

// Tracked APK link. Logs one row per visitor per day per source (bots, link previews and HEAD requests are ignored),
// then always redirects to the file. A logging error never blocks the download.
// Visitor identity is a first-party anonymous cookie (random ID per browser), NOT the IP: many people share one
// public IP (home Wi-Fi, campus, mobile carrier NAT). A browser without the cookie counts as a new visitor and
// gets one; IP is used only as a flood guard (never as the identity). Clients that refuse cookies can count more than once a day.
const APK_URL = 'https://github.com/edumahmoud/attendo-releases/releases/latest/download/AttenDo.apk';
const COOKIE = 'attendo_dl';
const ID_RE = /^[a-f0-9]{32}$/;

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const res = NextResponse.redirect(APK_URL, 302);
  // Which of our two buttons sent this: the download site (`src=site`, default)
  // or the app's own update button (`src=app`). The column splits the counter.
  const source = normalizeDownloadSource(request.nextUrl.searchParams.get('src'));
  try {
    const ua = request.headers.get('user-agent') || '';
    let id = request.cookies.get(COOKIE)?.value || '';
    const hasCookie = ID_RE.test(id);
    if (!hasCookie) id = randomBytes(16).toString('hex');
    res.cookies.set(COOKIE, id, { maxAge: 60 * 60 * 24 * 365, httpOnly: true, sameSite: 'lax', secure: true, path: '/' });
    if (request.method === 'GET' && !isBot(ua) && !request.headers.get('purpose')?.toLowerCase().includes('prefetch')) {
      // Flood guard for cookie-less clients only: same IP + same browser string, a few per minute.
      const guardKey = createHash('sha256').update(`${clientIp(request.headers) || 'unknown'}|${ua}`).digest('hex').slice(0, 16);
      if (hasCookie || checkRateLimit(request, `dl:${guardKey}`, 6).allowed) {
        const day = new Date().toISOString().slice(0, 10);
        await supabaseServer.from('download_events').upsert(
          {
            kind: 'apk',
            day,
            source,
            visitor: createHash('sha256').update(`${id}|${day}`).digest('hex').slice(0, 32),
            country: geoVal(request.headers.get('x-vercel-ip-country')),
            os: parseOs(ua),
          },
          { onConflict: 'kind,day,visitor,source', ignoreDuplicates: true },
        );
      }
    }
  } catch { /* never block the download */ }
  return res;
}
