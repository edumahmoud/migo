import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { clientIp } from '@/lib/audit-context';
import { isBot, parseOs, visitorKey, geoVal } from '@/lib/download-track';

// Tracked APK link. Logs one row per visitor per day (bots, link previews and HEAD requests are ignored),
// then always redirects to the file. A logging error never blocks the download.
const APK_URL = 'https://github.com/edumahmoud/attendo-releases/releases/latest/download/AttenDo.apk';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const ua = request.headers.get('user-agent') || '';
    if (request.method === 'GET' && !isBot(ua) && !request.headers.get('purpose')?.toLowerCase().includes('prefetch')) {
      const day = new Date().toISOString().slice(0, 10);
      await supabaseServer.from('download_events').upsert(
        {
          kind: 'apk',
          day,
          visitor: visitorKey(clientIp(request.headers) || 'unknown', ua, day),
          country: geoVal(request.headers.get('x-vercel-ip-country')),
          os: parseOs(ua),
        },
        { onConflict: 'kind,day,visitor', ignoreDuplicates: true },
      );
    }
  } catch { /* never block the download */ }
  return NextResponse.redirect(APK_URL, 302);
}
