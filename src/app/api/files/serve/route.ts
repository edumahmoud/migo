import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { streamFromStorage } from '@/lib/stream-file';
import { PRIVATE_BUCKETS, parsePublicStorageUrl, canAccessFile, type PrivateBucket } from '@/lib/file-access';

export const dynamic = 'force-dynamic';

/**
 * GET /api/files/serve?bucket=<bucket>&path=<path>
 *     or /api/files/serve?u=<legacy public storage URL>
 *
 * Private-bucket file serving: authenticates the caller, checks ownership /
 * enrollment / sharing via canAccessFile, then streams the bytes back through
 * this function. Works for <img>, <video> (Range is forwarded, so seeking
 * works), downloads and PDF viewers.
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

  // Stream the bytes through the app. A redirect would hand the browser a
  // signed storage URL, which anyone can copy out of DevTools and use without
  // the platform; the client must only ever see this route.
  return streamFromStorage(request, bucket, path, {
    cacheControl: publicBranding ? 'public, max-age=300' : 'private, no-store',
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
