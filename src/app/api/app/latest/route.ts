import { NextResponse } from 'next/server';
import { apiNotFound } from '@/lib/api-not-found';

export const revalidate = 300;

// Latest published APK release, read server-side from the releases repo (the browser cannot fetch it
// directly: GitHub's asset host sends no CORS headers). version.json now carries the release notes
// written by the build workflow from release-notes.json, so the app shows real items, not fixed text.
const VERSION_URL = 'https://github.com/edumahmoud/attendo-releases/releases/latest/download/version.json';

type Notes = { fixes?: string[]; features?: string[]; improvements?: string[] };

function list(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

export async function GET() {
  try {
    const res = await fetch(VERSION_URL, { next: { revalidate: 300 }, cache: 'no-store' });
    if (!res.ok) return NextResponse.json({ error: 'unavailable' }, { status: 502 });
    const j = (await res.json()) as Record<string, unknown>;
    const notes = (j.notes && typeof j.notes === 'object' ? j.notes : {}) as Notes;
    return NextResponse.json(
      {
        versionCode: Number(j.versionCode) || 0,
        versionName: String(j.versionName || ''),
        apkUrl: String(j.apkUrl || ''),
        sha256: String(j.sha256 || ''),
        notes: {
          fixes: list(notes.fixes),
          features: list(notes.features),
          improvements: list(notes.improvements),
        },
      },
      { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600' } },
    );
  } catch {
    return NextResponse.json({ error: 'unavailable' }, { status: 502 });
  }
}

export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
