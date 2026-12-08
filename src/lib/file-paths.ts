/**
 * Client-safe storage path helpers: no server imports, so both client
 * components and the /api/files/serve route can use them.
 */

export type PrivateBucket =
  | 'user-files'
  | 'video-files'
  | 'subject-files'
  | 'report-evidence'
  | 'lesson-images';

export const PRIVATE_BUCKETS: ReadonlySet<string> = new Set<PrivateBucket>([
  'user-files',
  'video-files',
  'subject-files',
  'report-evidence',
  'lesson-images',
]);

/** Parse a legacy public storage URL into {bucket, path}; null when it is not one. */
export function parsePublicStorageUrl(raw: string): { bucket: string; path: string } | null {
  try {
    const u = new URL(raw);
    const m = u.pathname.match(/^\/storage\/v1\/object\/public\/([^/]+)\/(.+)$/);
    if (!m) return null;
    return { bucket: m[1], path: decodeURIComponent(m[2]) };
  } catch {
    return null;
  }
}
