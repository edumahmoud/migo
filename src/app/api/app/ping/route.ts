import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { clientIp } from '@/lib/audit-context';
import { checkRateLimit } from '@/lib/api-security';

// Called by the Android app on launch (before login). Stores one anonymous row per device:
// id, app version, model, Android version, IP, coarse region (from Vercel's free geo headers),
// last seen, and the user if someone is signed in. Public by design; abuse guard: 20 pings per IP
// per minute, ID format check, Android user agent only.
// Answers what the admin set for this device so the app can show an update or notice screen.
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const NATIVE_RE = /^[0-9a-f]{16}$/;
const VER_RE = /^\d{1,3}(\.\d{1,4}){1,3}$/;
const OPEN = { forceUpdate: false, notice: null, blocked: false };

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
    // IP is only a flood guard (many phones can share one public IP). The real limit is per device ID, below.
    if (!checkRateLimit(request, undefined, 2000).allowed) return NextResponse.json(OPEN);
    const body = await request.json().catch(() => ({} as Record<string, unknown>));
    const cookieId = typeof body.deviceId === 'string' ? body.deviceId : '';
    // New app versions send the Android ID (survives reinstall); old ones only the cookie ID.
    const nativeId = typeof body.nativeId === 'string' && NATIVE_RE.test(body.nativeId) ? body.nativeId : '';
    const deviceId = nativeId || cookieId;
    const appVersion = typeof body.appVersion === 'string' && VER_RE.test(body.appVersion) ? body.appVersion : null;
    const ua = request.headers.get('user-agent') || '';
    if (ID_RE.test(deviceId) && !checkRateLimit(request, `dev:${deviceId}`, 20).allowed) return NextResponse.json(OPEN);
    if (!ID_RE.test(deviceId) || (cookieId && !ID_RE.test(cookieId)) || !/Android/i.test(ua)) return NextResponse.json(OPEN);
    const ua0 = parseUa(ua);
    // New app versions send the real hardware info from the native side; the user agent is the fallback.
    const info = (body.info && typeof body.info === 'object' ? body.info : {}) as Record<string, unknown>;
    const clean = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/[^\x20-\x7E]/g, '').trim().slice(0, n) : '') || null;
    const model = clean(info.model, 60) || ua0.model;
    const os = clean(info.release, 20) || ua0.os;
    const manufacturer = clean(info.manufacturer, 40);
    const sdkRaw = Number(info.sdk);
    const sdk = Number.isInteger(sdkRaw) && sdkRaw >= 1 && sdkRaw <= 99 ? sdkRaw : null;
    const h = request.headers;

    // First launch of a version with the native ID: fold the old cookie-ID row into it so nothing counts twice.
    if (nativeId && cookieId && cookieId !== nativeId) {
      const { data: both } = await supabaseServer.from('app_devices').select('device_id').in('device_id', [cookieId, nativeId]);
      const ids = new Set((both ?? []).map((r: { device_id: string }) => r.device_id));
      if (ids.has(cookieId)) {
        if (ids.has(nativeId)) await supabaseServer.from('app_devices').delete().eq('device_id', cookieId);
        else await supabaseServer.from('app_devices').update({ device_id: nativeId }).eq('device_id', cookieId);
      }
    }

    const row: Record<string, unknown> = {
      device_id: deviceId,
      last_seen: new Date().toISOString(),
      app_version: appVersion,
      model,
      os_version: os,
      manufacturer,
      sdk_int: sdk,
      ip: clientIp(h) || null,
      country: geo(h.get('x-vercel-ip-country')),
      region: geo(h.get('x-vercel-ip-country-region')),
      city: geo(h.get('x-vercel-ip-city')),
    };
    // The app's push token (anonymous, no login needed). Kept so the admin can push a notice to this device.
    if (typeof body.fcmToken === 'string' && body.fcmToken.length >= 20 && body.fcmToken.length <= 4096 && /^[\w:.-]+$/.test(body.fcmToken)) row.fcm_token = body.fcmToken;
    if (h.get('authorization')) {
      const auth = await authenticateRequest(request).catch(() => null);
      if (auth && auth.success) row.user_id = auth.user.id;
    }
    // Upsert never touches first_seen, update_from_version or notice of an existing row.
    await supabaseServer.from('app_devices').upsert(row, { onConflict: 'device_id' });

    const { data: dev } = await supabaseServer
      .from('app_devices')
      .select('update_from_version, notice, blocked')
      .eq('device_id', deviceId)
      .maybeSingle();
    return NextResponse.json({
      forceUpdate: !!dev?.update_from_version && dev.update_from_version === appVersion,
      notice: dev?.notice || null,
      blocked: dev?.blocked === true,
    });
  } catch {
    return NextResponse.json(OPEN);
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
