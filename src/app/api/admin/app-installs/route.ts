import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/admin/app-installs
 *
 * Phones that currently have the Android app installed and signed in:
 * one device_tokens row per phone. A phone is unlinked on logout and when
 * Android reports the token invalid (after uninstall, on the next push),
 * so the number can briefly include a just-uninstalled app. Phones that
 * never opened this version of the app are not counted.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { data, error } = await supabaseServer
    .from('device_tokens')
    .select('user_id')
    .eq('platform', 'android')
    .limit(100000);
  if (error) return NextResponse.json({ success: false, error: 'failed' }, { status: 500 });

  const rows = data ?? [];
  return NextResponse.json({
    success: true,
    devices: rows.length,
    users: new Set(rows.map((r: { user_id: string }) => r.user_id)).size,
  });
}
