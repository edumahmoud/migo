import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data: devices, count } = await supabaseServer
    .from('app_devices')
    .select(
      'device_id, first_seen, last_seen, app_version, model, os_version, ip, country, region, city, blocked, update_from_version, notice, user:users(full_name)',
      { count: 'exact' },
    )
    .order('last_seen', { ascending: false })
    .limit(500);
  const { count: active24h } = await supabaseServer
    .from('app_devices')
    .select('device_id', { count: 'exact', head: true })
    .gte('last_seen', new Date(Date.now() - 24 * 3600_000).toISOString());

  return NextResponse.json({ success: true, total: count ?? 0, active24h: active24h ?? 0, devices: devices ?? [] });
}

/**
 * POST { deviceIds: string[], action: 'block' | 'unblock' | 'force_update' | 'clear_update' | 'notice' | 'clear_notice', notice? }
 * Applies one action to the chosen devices (a single device or a filtered group chosen in the admin page).
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const ids = Array.isArray(body.deviceIds) ? (body.deviceIds as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 500) : [];
  if (ids.length === 0) return NextResponse.json({ success: false, error: 'no devices' }, { status: 400 });

  const now = new Date().toISOString();
  switch (body.action) {
    case 'block':
      await supabaseServer.from('app_devices').update({ blocked: true, blocked_at: now }).in('device_id', ids);
      break;
    case 'unblock':
      await supabaseServer.from('app_devices').update({ blocked: false, blocked_at: null }).in('device_id', ids);
      break;
    case 'force_update': {
      // Each device is told to update from the version it runs now; it clears itself when the version changes.
      const { data: rows } = await supabaseServer.from('app_devices').select('device_id, app_version').in('device_id', ids);
      for (const r of rows ?? []) {
        if (r.app_version) await supabaseServer.from('app_devices').update({ update_from_version: r.app_version }).eq('device_id', r.device_id);
      }
      break;
    }
    case 'clear_update':
      await supabaseServer.from('app_devices').update({ update_from_version: null }).in('device_id', ids);
      break;
    case 'notice': {
      const text = typeof body.notice === 'string' ? body.notice.trim().slice(0, 500) : '';
      if (!text) return NextResponse.json({ success: false, error: 'empty notice' }, { status: 400 });
      await supabaseServer.from('app_devices').update({ notice: text }).in('device_id', ids);
      break;
    }
    case 'clear_notice':
      await supabaseServer.from('app_devices').update({ notice: null }).in('device_id', ids);
      break;
    default:
      return NextResponse.json({ success: false, error: 'bad action' }, { status: 400 });
  }
  return NextResponse.json({ success: true, count: ids.length });
}
