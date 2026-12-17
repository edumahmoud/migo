import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { getCache, setCache, isCacheValid } from '@/lib/platform-announcements-cache';
import { audienceForRole } from '@/lib/announcement-audience';
import { getUserRole } from '@/lib/auth-helpers';

// Force dynamic rendering — never cache this API response at the Next.js level
export const dynamic = 'force-dynamic';

// The role of the caller, read from their session — never from the request body or
// query string, which anyone can set. No session means no role: the login screen
// only ever sees announcements aimed at everyone.
async function callerRole(request: NextRequest): Promise<string | null> {
  const authHeader = request.headers.get('authorization');
  if (!authHeader?.startsWith('Bearer ')) return null;
  try {
    const { data: { user } } = await supabaseServer.auth.getUser(authHeader.substring(7));
    if (!user) return null;
    return await getUserRole(user.id);
  } catch {
    return null;
  }
}

// GET /api/platform-announcements
// Active announcements for the caller: everything aimed at everyone, plus the ones
// aimed at the caller's own role.
export async function GET(request: NextRequest) {
  const own = audienceForRole(await callerRole(request));
  const now = new Date().toISOString();

  try {
    // The cache holds the raw active rows. The audience filter runs per request,
    // otherwise one role's list would be served to the next caller.
    let rows: Record<string, unknown>[];
    const cached = isCacheValid() ? getCache() : null;

    if (cached) {
      rows = cached.data as Record<string, unknown>[];
    } else {
      const { data, error } = await supabaseServer
        .from('platform_announcements')
        .select('id, title, message, title_en, message_en, type, image_url, bg_color, icon, display_location, display_size, audience, is_active, start_at, end_at, created_at')
        .eq('is_active', true)
        .lte('start_at', now)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('[platform-announcements] Query error:', error.message, error.code);
        // Don't cache errors — let the next request try again
        return NextResponse.json({ success: true, data: [] });
      }

      rows = (data || []) as Record<string, unknown>[];
      setCache(rows);
    }

    // Filter out announcements that have ended (end_at IS NOT NULL AND end_at <= now),
    // and the ones aimed at another audience.
    const activeData = rows.filter((item) => {
      const live = item.end_at === null || (item.end_at as string) > now;
      const aimed = (item.audience ?? 'all') === 'all' || item.audience === own;
      return live && aimed;
    });

    return NextResponse.json({ success: true, data: activeData });
  } catch (err) {
    console.error('[platform-announcements] Unhandled error:', err);
    return NextResponse.json({ success: true, data: [] });
  }
}

// POST /api/platform-announcements - track a view for a platform announcement
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { announcement_id } = body;

    if (!announcement_id) {
      return NextResponse.json(
        { success: false, error: API_ERRORS.ANNOUNCEMENT_ID_REQUIRED, code: 'ANNOUNCEMENT_ID_REQUIRED' },
        { status: 400 }
      );
    }

    // SECURITY (audit #7): the client-supplied user_id was trusted
    // verbatim, letting anyone forge view records as any user. Derive the
    // viewer from the session instead; anonymous views record null.
    let viewerId: string | null = null;
    const authHeader = request.headers.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      const { data: { user } } = await supabaseServer.auth.getUser(authHeader.substring(7));
      viewerId = user?.id ?? null;
    }

    // One view row per signed-in user per announcement (the unique index on
    // (announcement_id, user_id) enforces it). views_count counts distinct
    // viewers, so it only moves when this insert actually created a row: a repeat
    // view fails the unique index and must not inflate reach.
    // An anonymous view has no user to dedupe against (user_id is NULL and
    // Postgres treats NULLs as distinct), so it is neither counted nor recorded.
    if (viewerId === null) {
      return NextResponse.json({ success: true, counted: false });
    }

    const { error: viewError } = await supabaseServer
      .from('platform_announcement_views')
      .insert({
        announcement_id,
        user_id: viewerId,
        viewed_at: new Date().toISOString(),
      });

    if (viewError) {
      // A duplicate view is the normal case, not an error worth counting.
      return NextResponse.json({ success: true, counted: false });
    }

    // Atomic increment — one statement in the database, never read-then-write.
    const { error: updateError } = await supabaseServer.rpc('increment_platform_announcement_views', {
      announcement_id_input: announcement_id,
    });

    if (updateError) {
      console.error('[platform-announcements] view increment failed:', updateError.message);
      return NextResponse.json({ success: true, counted: false });
    }

    return NextResponse.json({ success: true, counted: true });
  } catch (error) {
    console.error('Track platform announcement view error:', error);
    return NextResponse.json(
      { success: false, error: API_ERRORS.UNEXPECTED_ERROR, code: 'UNEXPECTED_ERROR' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
