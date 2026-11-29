import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { clientIp } from '@/lib/audit-context';
import { checkRateLimit } from '@/lib/api-security';

// Called by the Android app on launch (before login). Stores one anonymous row per device:
// id, app version, model, Android version, IP, coarse region (from Vercel's free geo headers),
// last seen, and the user if someone is signed in. Public by design; abuse guard: 20 pings per IP
// per minute, ID format check, Android user agent only.
// Answers what the admin set for this device so the app can show a block, update or notice screen.
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const VER_RE = /^\d{1,3}(\.\d{1,4}){1,3}$/;
const OPEN = { blocked: false, forceUpdate: false, notice: null };

function parseUa(ua: string): { model: string | null; os: string | null } {
  const m = ua.match(/Android\s+([\d.]+);\s*([^)]*?)(?:\sBuild\/|;|\))/i);
  return { os: m ? m[1] : null, model: m && m[2] ? m[2].trim().slice(0, 60) : null };
}
const geo = (v: string | null): string | null => {
  if (!v) return null;
  try { return decodeURIComponent(v).slice(0, 60); } catch { return v.slice(0, 60); }
};

export async function POST(request: NextRequest) {
  try {
    if (!checkRateLimit(request).allowed) return NextResponse.json(OPEN);
    const body = await request.json().catch(() => ({} as Record<string, unknown>));
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId : '';
    const appVersion = typeof body.appVersion === 'string' && VER_RE.test(body.appVersion) ? body.appVersion : null;
    const ua = request.headers.get('user-agent') || '';
    if (!ID_RE.test(deviceId) || !/Android/i.test(ua)) return NextResponse.json(OPEN);
    const { model, os } = parseUa(ua);
    const h = request.headers;

    const row: Record<string, unknown> = {
      device_id: deviceId,
      last_seen: new Date().toISOString(),
      app_version: appVersion,
      model,
      os_version: os,
      ip: clientIp(h) || null,
      country: geo(h.get('x-vercel-ip-country')),
      region: geo(h.get('x-vercel-ip-country-region')),
      city: geo(h.get('x-vercel-ip-city')),
    };
    if (h.get('authorization')) {
      const auth = await authenticateRequest(request).catch(() => null);
      if (auth && auth.success) row.user_id = auth.user.id;
    }
    // Upsert never touches first_seen, blocked, update_from_version or notice of an existing row.
    await supabaseServer.from('app_devices').upsert(row, { onConflict: 'device_id' });

    const { data: dev } = await supabaseServer
      .from('app_devices')
      .select('blocked, update_from_version, notice')
      .eq('device_id', deviceId)
      .maybeSingle();
    return NextResponse.json({
      blocked: !!dev?.blocked,
      forceUpdate: !!dev?.update_from_version && dev.update_from_version === appVersion,
      notice: dev?.notice || null,
    });
  } catch {
    return NextResponse.json(OPEN);
  }
}
