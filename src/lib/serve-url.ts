import { PRIVATE_BUCKETS, parsePublicStorageUrl } from '@/lib/file-access';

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
