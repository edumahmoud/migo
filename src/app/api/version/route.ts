import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Reports the running deploy so long-lived clients (PWA / APK webview) can
// detect a newer release and reload themselves. No auth needed: the commit sha
// is already public in the repo.
export function GET() {
  const v = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ?? 'dev';
  return NextResponse.json({ v }, { headers: { 'Cache-Control': 'no-store' } });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
