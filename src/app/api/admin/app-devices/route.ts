import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { pushFcmToToken } from '@/lib/fcm';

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
  const devices = ((rows ?? []) as Array<{ device_id: string; user_id: string | null } & Record<string, unknown>>)
    .map((r) => ({ ...r, user: r.user_id ? byId.get(r.user_id) ?? null : null }));
  const { count: active24h } = await supabaseServer
    .from('app_devices')
    .select('device_id', { count: 'exact', head: true })
    .gte('last_seen', new Date(Date.now() - 24 * 3600_000).toISOString());

  // The web channel: PWA and iOS installs live in web_installs, not app_devices, so the
  // device screen reads both and shows them side by side with the same columns.
  const { data: webRows, count: webCount } = await supabaseServer
    .from('web_installs')
    .select('install_id, first_seen, last_seen, launches, os, browser, ip, country, region, city, user_id', { count: 'exact' })
    .order('last_seen', { ascending: false })
    .limit(500);
  const webUserIds = [...new Set((webRows ?? []).map((r: { user_id: string | null }) => r.user_id).filter(Boolean) as string[])];
  const missing = webUserIds.filter((id) => !byId.has(id));
  if (missing.length > 0) {
    const { data: more } = await supabaseServer.from('users').select('id, full_name:name, email').in('id', missing);
    for (const u of (more ?? []) as Array<{ id: string; full_name: string; email: string }>) byId.set(u.id, u);
  }
  const webInstalls = (webRows ?? []).map((r: { user_id: string | null }) => ({ ...r, user: r.user_id ? byId.get(r.user_id) ?? null : null }));

  // The registry and the live sessions are what say whether this device is a shared one
  // and whether someone is on it right now.
  const deviceIds = (rows ?? []).map((r: { device_id: string }) => r.device_id);
  const { data: registryRows } = deviceIds.length
    ? await supabaseServer.from('device_registry').select('device_id, is_shared, label, last_ip, first_seen, last_seen').in('device_id', deviceIds)
    : { data: [] as Array<Record<string, unknown>> };
  const registryRowsTyped = (registryRows ?? []) as Array<{ device_id: string } & Record<string, unknown>>;
  const registryById = new Map<string, Record<string, unknown>>(registryRowsTyped.map((r) => [r.device_id, r]));
  const { data: sessionRows } = await supabaseServer
    .from('user_sessions')
    .select('device_id, is_active, last_activity')
    .eq('is_active', true)
    .limit(1000);
  const activeByDevice = new Map<string, string>();
  for (const s of (sessionRows ?? []) as Array<{ device_id: string | null; last_activity: string | null }>) {
    if (s.device_id) activeByDevice.set(s.device_id, s.last_activity ?? '');
  }
  const devicesWithState = devices.map((d) => ({
    ...d,
    registry: registryById.get(d.device_id) ?? null,
    active_session: activeByDevice.get(d.device_id) ?? null,
  }));

  return NextResponse.json({
    success: true,
    total: count ?? 0,
    active24h: active24h ?? 0,
    devices: devicesWithState,
    web_total: webCount ?? 0,
    web_installs: webInstalls,
  });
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
  if (ids.length === 0) return NextResponse.json({ success: false, error: API_ERRORS.NO_DEVICES, code: 'NO_DEVICES' }, { status: 400 });

  const now = new Date().toISOString();
  switch (body.action) {
    case 'force_update': {
      // Each device is told to update from the version it runs now; it clears itself when the version changes.
      const { data: rows } = await supabaseServer.from('app_devices').select('device_id, app_version, fcm_token').in('device_id', ids);
      // One update per distinct version, not one per device: 500 devices on three
      // builds used to mean 500 round trips.
      const byVersion = new Map<string, string[]>();
      for (const r of rows ?? []) {
        if (!r.app_version) continue;
        const list = byVersion.get(r.app_version) ?? [];
        list.push(r.device_id);
        byVersion.set(r.app_version, list);
      }
      for (const [version, deviceIds] of byVersion) {
        await supabaseServer.from('app_devices').update({ update_from_version: version }).in('device_id', deviceIds);
      }
      let pushed = 0;
      const staleTokens: string[] = [];
      for (const r of rows ?? []) {
        // A real system notification, so the person knows even with the app closed. Tapping it opens the app, which shows the update dialog.
        if (!r.fcm_token) continue;
        const res = await pushFcmToToken(r.fcm_token, { title: 'AttenDo', body: 'يوجد تحديث جديد. افتح التطبيق وحدّثه الآن.', type: 'admin_update' });
        if (res === 'ok') pushed++;
        else if (res === 'invalid') staleTokens.push(r.fcm_token);
      }
      if (staleTokens.length) {
        await supabaseServer.from('app_devices').update({ fcm_token: null }).in('fcm_token', staleTokens);
      }
      return NextResponse.json({ success: true, count: ids.length, pushed });
    }
    case 'clear_update':
      await supabaseServer.from('app_devices').update({ update_from_version: null }).in('device_id', ids);
      break;
    case 'notice': {
      const text = typeof body.notice === 'string' ? body.notice.trim().slice(0, 500) : '';
      if (!text) return NextResponse.json({ success: false, error: API_ERRORS.NOTICE_EMPTY, code: 'NOTICE_EMPTY' }, { status: 400 });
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
      return NextResponse.json({ success: false, error: API_ERRORS.INVALID_ACTION, code: 'INVALID_ACTION' }, { status: 400 });
  }
  return NextResponse.json({ success: true, count: ids.length });
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
