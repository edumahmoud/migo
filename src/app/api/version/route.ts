import { NextResponse } from 'next/server';

// Rendered once at build time and served from the CDN: every open tab asks for it, and the
// answer only changes when a new deploy replaces it. Nothing here needs a function run.
export const dynamic = 'force-static';
export const revalidate = 300;

// Reports the running deploy so long-lived clients (PWA / APK webview) can
// detect a newer release and reload themselves. No auth needed: the commit sha
// is already public in the repo.
export function GET() {
  const v = process.env.VERCEL_GIT_COMMIT_SHA ?? process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ?? 'dev';
  return NextResponse.json(
    { v },
    { headers: { 'Cache-Control': 'public, max-age=0, s-maxage=300, stale-while-revalidate=600' } },
  );
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
