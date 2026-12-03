import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { PRIVATE_BUCKETS, parsePublicStorageUrl, canAccessFile, type PrivateBucket } from '@/lib/file-access';

export const dynamic = 'force-dynamic';

/**
 * GET /api/files/serve?bucket=<bucket>&path=<path>
 *     or /api/files/serve?u=<legacy public storage URL>
 *
 * Private-bucket file serving: authenticates the caller, checks ownership /
 * enrollment / sharing via canAccessFile, then redirects (302) to a
 * short-lived Supabase signed URL. Works for <img>, <video> (range requests
 * go straight to the CDN after the redirect), downloads and PDF viewers.
 */
export async function GET(request: NextRequest) {
  let bucket = request.nextUrl.searchParams.get('bucket') ?? '';
  let path = request.nextUrl.searchParams.get('path') ?? '';

  const legacy = request.nextUrl.searchParams.get('u');
  if (legacy) {
    const parsed = parsePublicStorageUrl(legacy);
    if (!parsed) return NextResponse.json({ error: 'رابط ملف غير صالح' }, { status: 400 });
    bucket = parsed.bucket;
    path = parsed.path;
  }

  if (!PRIVATE_BUCKETS.has(bucket) || !path || path.includes('..')) {
    return NextResponse.json({ error: 'ملف غير معروف' }, { status: 400 });
  }

  // Institution branding (logo) is shown to signed-out visitors on the landing
  // and login pages, so it stays reachable without a session — it was public
  // before the buckets were made private.
  const publicBranding = bucket === 'user-files' && path.startsWith('institution/');

  if (!publicBranding) {
    const auth = await authenticateRequest(request);
    if (!auth.success) return authErrorResponse(auth);

    const allowed = await canAccessFile(auth.user.id, bucket as PrivateBucket, path).catch(() => false);
    if (!allowed) {
      return NextResponse.json({ error: 'غير مصرح بالوصول لهذا الملف' }, { status: 403 });
    }
  }

  // Videos can play for hours: give them a longer-lived URL than documents.
  const ttl = bucket === 'video-files' ? 6 * 3600 : 3600;
  const { data, error } = await supabaseServer.storage.from(bucket).createSignedUrl(path, ttl);
  if (error || !data?.signedUrl) {
    return NextResponse.json({ error: 'الملف غير موجود' }, { status: 404 });
  }

  // Let the browser reuse the redirect briefly; the signed URL itself stays
  // valid for `ttl` regardless.
  return NextResponse.redirect(data.signedUrl, {
    status: 302,
    headers: { 'Cache-Control': publicBranding ? 'public, max-age=300' : 'private, max-age=300' },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
