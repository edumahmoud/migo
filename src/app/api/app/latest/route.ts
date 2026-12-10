import { NextResponse } from 'next/server';
import { apiNotFound } from '@/lib/api-not-found';
import { parseNotes } from '@/lib/release-notes';

export const revalidate = 300;

// Latest published APK release, read server-side from the releases repo (the browser cannot fetch it
// directly: GitHub's asset host sends no CORS headers).
// `notes` is plain readable text: the native update dialog shows it as-is, so it must never be JSON.
// This route turns it into sections for the card and still copes with the older JSON-object form.
const VERSION_URL = 'https://github.com/edumahmoud/attendo-releases/releases/latest/download/version.json';

export async function GET() {
  try {
    const res = await fetch(VERSION_URL, { next: { revalidate: 300 }, cache: 'no-store' });
    if (!res.ok) return NextResponse.json({ error: 'unavailable' }, { status: 502 });
    const j = (await res.json()) as Record<string, unknown>;
    return NextResponse.json(
      {
        versionCode: Number(j.versionCode) || 0,
        versionName: String(j.versionName || ''),
        apkUrl: String(j.apkUrl || ''),
        sha256: String(j.sha256 || ''),
        // `notes` is plain text for the native dialog; the structured lists ride
        // along as notesSections. Either form works here.
        notes: parseNotes(j.notesSections ?? j.notes),
      },
      { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=120' } },
    );
  } catch {
    return NextResponse.json({ error: 'unavailable' }, { status: 502 });
  }
}

export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
