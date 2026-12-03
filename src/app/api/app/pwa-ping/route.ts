import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { clientIp } from '@/lib/audit-context';
import { checkRateLimit } from '@/lib/api-security';
import { isBot, parseOs, parseBrowser, geoVal } from '@/lib/download-track';

// Called by the installed web app (PWA, any OS) when it opens in standalone mode, and on the browser "appinstalled"
// event. One row per random browser ID, so reinstalling or reopening never adds a row. Public by design; guards:
// rate limit, ID format, no bots, not the Android app's WebView (that one is counted in app_devices).
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export async function POST(request: NextRequest) {
  const ok = NextResponse.json({ ok: true });
  try {
    // Many people can share one public IP (home Wi-Fi, campus, mobile carrier NAT), so the IP limit is only a flood guard.
    if (!checkRateLimit(request, undefined, 2000).allowed) return ok;
    const body = await request.json().catch(() => ({} as Record<string, unknown>));
    const id = typeof body.installId === 'string' ? body.installId : '';
    const event = body.event === 'installed' ? 'installed' : 'launch';
    const ua = request.headers.get('user-agent') || '';
    // The real per-client limit is per install ID, not per IP.
    if (ID_RE.test(id) && !checkRateLimit(request, `pwa:${id}`, 20).allowed) return ok;
    if (!ID_RE.test(id) || isBot(ua) || /;\s*wv\)/i.test(ua) || body.native === true) return ok;
    const h = request.headers;
    const os = parseOs(ua, body.touch === true);
    const base: Record<string, unknown> = {
      last_seen: new Date().toISOString(),
      os,
      browser: parseBrowser(ua),
      ip: clientIp(h) || null,
      country: geoVal(h.get('x-vercel-ip-country')),
      region: geoVal(h.get('x-vercel-ip-country-region')),
      city: geoVal(h.get('x-vercel-ip-city')),
    };
    if (h.get('authorization')) {
      const auth = await authenticateRequest(request).catch(() => null);
      if (auth && auth.success) base.user_id = auth.user.id;
    }
    const { data: cur } = await supabaseServer.from('web_installs').select('launches').eq('install_id', id).maybeSingle();
    if (cur) {
      await supabaseServer.from('web_installs').update({ ...base, launches: (cur.launches ?? 0) + (event === 'launch' ? 1 : 0) }).eq('install_id', id);
    } else {
      const { error } = await supabaseServer.from('web_installs').insert({ install_id: id, ...base, launches: event === 'launch' ? 1 : 0 });
      if (error) await supabaseServer.from('web_installs').update(base).eq('install_id', id); // lost a race: row exists now
    }
  } catch { /* fail open */ }
  return ok;
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
