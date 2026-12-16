import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * Stream a private storage object through the app instead of redirecting the
 * browser to a signed storage URL. The client only ever holds our own route;
 * the signed URL is created per request, used server-side, and discarded.
 *
 * Range headers are forwarded so seeking, resume and partial downloads keep
 * working exactly as they did when the browser talked to storage directly.
 */
export async function streamFromStorage(
  request: NextRequest,
  bucket: string,
  path: string,
  options: { cacheControl?: string } = {}
): Promise<NextResponse> {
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
  headers.set('Cache-Control', options.cacheControl ?? 'private, no-store');
  headers.set('Content-Disposition', 'inline');
  const length = upstream.headers.get('content-length');
  if (length) headers.set('Content-Length', length);
  const contentRange = upstream.headers.get('content-range');
  if (contentRange) headers.set('Content-Range', contentRange);

  return new NextResponse(upstream.body, { status: upstream.status, headers });
}
