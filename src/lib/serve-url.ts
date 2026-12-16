import { PRIVATE_BUCKETS, parsePublicStorageUrl } from '@/lib/file-paths';

/**
 * Client-side: convert a stored (legacy public) storage URL into the
 * authorized serving route. Returns the input unchanged for public buckets,
 * external URLs, or anything that is not a storage URL.
 */
export function fileServeUrl(storedUrl: string | null | undefined): string {
  if (!storedUrl) return '';
  const parsed = parsePublicStorageUrl(storedUrl);
  if (!parsed || !PRIVATE_BUCKETS.has(parsed.bucket)) return storedUrl;
  return `/api/files/serve?bucket=${encodeURIComponent(parsed.bucket)}&path=${encodeURIComponent(parsed.path)}`;
}

/**
 * Client-side: the playback URL for a video. Same idea as fileServeUrl, but it
 * points at /api/files/play, which streams the bytes through the app with a
 * short-lived token instead of redirecting the browser to storage.
 */
export function videoPlayUrl(storedUrl: string | null | undefined): string {
  if (!storedUrl) return '';
  const parsed = parsePublicStorageUrl(storedUrl);
  if (!parsed || !PRIVATE_BUCKETS.has(parsed.bucket)) return storedUrl;
  return `/api/files/play?bucket=${encodeURIComponent(parsed.bucket)}&path=${encodeURIComponent(parsed.path)}`;
}
