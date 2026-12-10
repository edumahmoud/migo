import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { pushFcmToToken } from '@/lib/fcm';
import { setDeviceShared } from '@/lib/device-accounts';

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data: rows, count, error: listErr } = await supabaseServer
    .from('app_devices')
    .select(
      'device_id, first_seen, last_seen, app_version, model, os_version, manufacturer, sdk_int, ip, country, region, city, update_from_version, notice, user_id, blocked',
      { count: 'exact' },
    )
    .order('last_seen', { ascending: false })
    .limit(500);
  if (listErr) console.error('[app-devices]', listErr.message);
  const userIds = [...new Set((rows ?? []).map((r: { user_id: string | null }) => r.user_id).filter(Boolean) as string[])];
  const { data: us } = userIds.length
    ? await supabaseServer.from('users').select('id, full_name:name, email').in('id', userIds)
    : { data: [] as { id: string; full_name: string; email: string }[] };
  const byId = new Map((us ?? []).map((u: { id: string; full_name: string; email: string }) => [u.id, u]));
  const devices = (rows ?? []).map((r: { user_id: string | null }) => ({ ...r, user: r.user_id ? byId.get(r.user_id) ?? null : null }));
  const { count: active24h } = await supabaseServer
    .from('app_devices')
    .select('device_id', { count: 'exact', head: true })
    .gte('last_seen', new Date(Date.now() - 24 * 3600_000).toISOString());

  return NextResponse.json({ success: true, total: count ?? 0, active24h: active24h ?? 0, devices });
}

/**
 * POST { deviceIds: string[], action: 'force_update' | 'clear_update' | 'notice' | 'clear_notice' | 'block' | 'unblock', notice? }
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
    // One account per device is the default. This is the admin's way to say a device
    // is meant to carry more than one (a family tablet, a lab machine), and to take
    // that back. Off unless an admin sets it.
    case 'mark_shared':
    case 'unmark_shared': {
      const shared = body.action === 'mark_shared';
      let updated = 0;
      for (const id of ids) {
        if (await setDeviceShared(id, shared, auth.user.id)) updated++;
      }
      return NextResponse.json({ success: true, updated, isShared: shared });
    }
    case 'force_update': {
      // Each device is told to update from the version it runs now; it clears itself when the version changes.
      const { data: rows } = await supabaseServer.from('app_devices').select('device_id, app_version, fcm_token').in('device_id', ids);
      let pushed = 0;
      for (const r of rows ?? []) {
        if (!r.app_version) continue;
        await supabaseServer.from('app_devices').update({ update_from_version: r.app_version }).eq('device_id', r.device_id);
        // Also a real system notification, so the person knows even with the app closed. Tapping it opens the app, which shows the update dialog.
        if (r.fcm_token) {
          const res = await pushFcmToToken(r.fcm_token, { title: 'AttenDo', body: 'يوجد تحديث جديد. افتح التطبيق وحدّثه الآن.', type: 'admin_update' });
          if (res === 'ok') pushed++;
          else if (res === 'invalid') await supabaseServer.from('app_devices').update({ fcm_token: null }).eq('device_id', r.device_id);
        }
      }
      return NextResponse.json({ success: true, count: ids.length, pushed });
    }
    case 'clear_update':
      await supabaseServer.from('app_devices').update({ update_from_version: null }).in('device_id', ids);
      break;
    case 'notice': {
      const text = typeof body.notice === 'string' ? body.notice.trim().slice(0, 500) : '';
      if (!text) return NextResponse.json({ success: false, error: 'empty notice' }, { status: 400 });
      // Real Android system notification first (works with the app closed). A device whose push could not
      // be sent (no token yet, old app, dead token) gets the in-app notice instead, shown when it opens.
      const { data: rows } = await supabaseServer.from('app_devices').select('device_id, fcm_token').in('device_id', ids);
      const pushed: string[] = [];
      const fallback: string[] = [];
      let noToken = 0;
      for (const id of ids) {
        const tok = (rows ?? []).find((r: { device_id: string; fcm_token: string | null }) => r.device_id === id)?.fcm_token;
        if (!tok) { noToken++; fallback.push(id); continue; }
        const r = await pushFcmToToken(tok, { title: 'AttenDo', body: text, type: 'admin_notice' });
        if (r === 'ok') pushed.push(id);
        else {
          fallback.push(id);
          if (r === 'invalid') await supabaseServer.from('app_devices').update({ fcm_token: null }).eq('device_id', id);
        }
      }
      if (pushed.length) await supabaseServer.from('app_devices').update({ notice: null }).in('device_id', pushed);
      if (fallback.length) await supabaseServer.from('app_devices').update({ notice: text }).in('device_id', fallback);
      return NextResponse.json({ success: true, count: ids.length, pushed: pushed.length, inApp: fallback.length, noToken });
    }
    case 'block':
      // Blocks the DEVICE (by its device ID), not the user. The app shows a blocked screen on its next launch.
      await supabaseServer.from('app_devices').update({ blocked: true, blocked_at: now }).in('device_id', ids);
      break;
    case 'unblock':
      await supabaseServer.from('app_devices').update({ blocked: false, blocked_at: null }).in('device_id', ids);
      break;
    case 'clear_notice':
      await supabaseServer.from('app_devices').update({ notice: null }).in('device_id', ids);
      break;
    default:
      return NextResponse.json({ success: false, error: 'bad action' }, { status: 400 });
  }
  return NextResponse.json({ success: true, count: ids.length });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
