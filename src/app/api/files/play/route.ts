import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { PRIVATE_BUCKETS, canAccessFile, type PrivateBucket } from '@/lib/file-access';
import { mintPlayToken, verifyPlayToken } from '@/lib/play-token';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/files/play?bucket=<bucket>&path=<path>
 *     then /api/files/play?t=<token>&bucket=...&path=...
 *
 * Video playback without ever handing the client a storage URL.
 *
 * 1. The player asks for the app route with a bucket and path. We authenticate,
 *    check access, and redirect to the same route carrying a 60-second token.
 * 2. Every byte after that is streamed through this function, honouring Range
 *    so seeking and resume keep working. The upstream storage URL is created
 *    per request, used server-side, and never leaves the server.
 * 3. A token is bound to the user it was minted for. A copied URL dies within
 *    a minute and does not work for anyone else even before that.
 */

const VIDEO_BUCKETS = new Set(['user-files', 'video-files']);
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;

export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams;
  const token = sp.get('t');
  const bucket = sp.get('bucket') ?? '';
  const path = sp.get('path') ?? '';

  if (token) {
    const payload = verifyPlayToken(token);
    if (payload) {
      const auth = await authenticateRequest(request);
      if (!auth.success || auth.user.id !== payload.u) {
        return NextResponse.json(
          { error: 'غير مصرح بالوصول لهذا الملف' },
          { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
        );
      }
      return streamObject(request, payload.b, payload.p);
    }
    // Expired or tampered: mint a fresh one only for a session that still has
    // access, so long playback never stalls on a 60-second token.
    const renewed = await authorizeAndMint(request, bucket, path);
    return (
      renewed ??
      NextResponse.json(
        { error: 'انتهت صلاحية الرابط' },
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
      )
    );
  }

  const minted = await authorizeAndMint(request, bucket, path);
  return (
    minted ??
    NextResponse.json(
      { error: 'ملف غير معروف' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    )
  );
}

async function authorizeAndMint(
  request: NextRequest,
  bucket: string,
  path: string
): Promise<NextResponse | null> {
  if (!bucket || !path || path.includes('..')) return null;
  if (!PRIVATE_BUCKETS.has(bucket) || !VIDEO_BUCKETS.has(bucket)) return null;
  if (!VIDEO_EXT.test(path)) return null;

  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth) as NextResponse;

  const allowed = await canAccessFile(auth.user.id, bucket as PrivateBucket, path).catch(() => false);
  if (!allowed) {
    return NextResponse.json(
      { error: 'غير مصرح بالوصول لهذا الملف' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const url = request.nextUrl.clone();
  url.search = '';
  url.searchParams.set('t', mintPlayToken(bucket, path, auth.user.id, 60));
  url.searchParams.set('bucket', bucket);
  url.searchParams.set('path', path);
  return NextResponse.redirect(url, {
    status: 302,
    headers: { 'Cache-Control': 'private, no-store' },
  });
}

async function streamObject(request: NextRequest, bucket: string, path: string): Promise<NextResponse> {
  const { data, error } = await supabaseServer.storage.from(bucket).createSignedUrl(path, 120);
  if (error || !data?.signedUrl) {
    return NextResponse.json(
      { error: 'الملف غير موجود' },
      { status: 404, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const range = request.headers.get('range');
  const upstream = await fetch(data.signedUrl, {
    headers: range ? { Range: range } : undefined,
    cache: 'no-store',
  });

  if (!upstream.ok && upstream.status !== 206) {
    return NextResponse.json(
      { error: 'تعذر تحميل الملف' },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const headers = new Headers();
  headers.set('Content-Type', upstream.headers.get('content-type') ?? 'application/octet-stream');
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'private, no-store');
  headers.set('Content-Disposition', 'inline');
  const length = upstream.headers.get('content-length');
  if (length) headers.set('Content-Length', length);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) headers.set('Content-Range', contentRange);

  return new NextResponse(upstream.body, { status: upstream.status, headers });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
