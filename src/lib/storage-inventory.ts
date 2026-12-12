import { supabaseServer } from '@/lib/supabase-server';

/**
 * Storage inventory for the superadmin data-management screen.
 *
 * Files in Supabase Storage live outside the database: wiping the tables that
 * point at a file leaves the file itself in the bucket, still counted against
 * the storage plan. This module reads what is actually sitting in the buckets
 * and deletes it on request, so the space can be taken back to zero.
 *
 * Both directions are read/write through the service-role client; the API route
 * that calls them enforces superadmin + destruct-token + password.
 */

export interface StorageObjectInfo {
  bucket: string;
  path: string;
  size: number;
  updatedAt: string | null;
  mimeType: string | null;
}

export interface StorageBucketInfo {
  name: string;
  isPublic: boolean;
  count: number;
  bytes: number;
  objects: StorageObjectInfo[];
  /** The bucket holds more files than the cap below; the list is partial. */
  truncated: boolean;
  error?: string;
}

export interface StorageInventory {
  buckets: StorageBucketInfo[];
  totalBytes: number;
  totalCount: number;
  truncated: boolean;
}

/** Files shown per bucket in the admin screen. */
const MAX_OBJECTS_PER_BUCKET = 500;
/** Files one delete request may remove; the UI can be run again for the rest. */
const MAX_OBJECTS_PER_DELETE = 2000;
const LIST_PAGE_SIZE = 100;
const MAX_FOLDER_DEPTH = 10;
/** Supabase Storage accepts at most this many paths per remove() call. */
const REMOVE_CHUNK = 100;

interface RawEntry {
  name: string;
  id?: string | null;
  updated_at?: string | null;
  metadata?: { size?: number | string; mimetype?: string } | null;
}

async function listFolder(bucket: string, prefix: string): Promise<{ entries: RawEntry[]; error?: string }> {
  const entries: RawEntry[] = [];
  for (let offset = 0; ; offset += LIST_PAGE_SIZE) {
    const { data, error } = await supabaseServer.storage.from(bucket).list(prefix, {
      limit: LIST_PAGE_SIZE,
      offset,
      sortBy: { column: 'name', order: 'asc' },
    });
    if (error) return { entries, error: error.message };
    if (!data || data.length === 0) break;
    entries.push(...(data as RawEntry[]));
    if (data.length < LIST_PAGE_SIZE) break;
  }
  return { entries };
}

/**
 * Every file in a bucket, walking the folder tree. Storage has no real folders
 * (they are implied by the paths), so an entry without an id is a prefix that
 * has to be listed in turn.
 */
async function walkBucket(
  bucket: string,
  limit: number,
): Promise<{ objects: StorageObjectInfo[]; error?: string; truncated: boolean }> {
  const objects: StorageObjectInfo[] = [];
  let error: string | undefined;

  const visit = async (prefix: string, depth: number): Promise<void> => {
    if (objects.length >= limit || error || depth > MAX_FOLDER_DEPTH) return;
    const listed = await listFolder(bucket, prefix);
    if (listed.error) {
      error = listed.error;
      return;
    }
    for (const entry of listed.entries) {
      if (objects.length >= limit) return;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.id === null || entry.id === undefined) {
        await visit(path, depth + 1);
        continue;
      }
      const rawSize = entry.metadata?.size;
      objects.push({
        bucket,
        path,
        size: Number(rawSize ?? 0) || 0,
        updatedAt: entry.updated_at ?? null,
        mimeType: entry.metadata?.mimetype ?? null,
      });
    }
  };

  await visit('', 0);
  return { objects, error, truncated: objects.length >= limit };
}

/** What every bucket currently holds, sizes included. */
export async function readStorageInventory(): Promise<StorageInventory> {
  const { data: buckets, error } = await supabaseServer.storage.listBuckets();
  if (error) throw new Error(error.message);

  const summaries: StorageBucketInfo[] = [];
  for (const bucket of buckets ?? []) {
    const walked = await walkBucket(bucket.name, MAX_OBJECTS_PER_BUCKET);
    summaries.push({
      name: bucket.name,
      isPublic: bucket.public === true,
      count: walked.objects.length,
      bytes: walked.objects.reduce((sum, o) => sum + o.size, 0),
      objects: walked.objects,
      truncated: walked.truncated,
      error: walked.error,
    });
  }

  // Biggest first: the space is what the admin came here for.
  summaries.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

  return {
    buckets: summaries,
    totalBytes: summaries.reduce((sum, b) => sum + b.bytes, 0),
    totalCount: summaries.reduce((sum, b) => sum + b.count, 0),
    truncated: summaries.some((b) => b.truncated),
  };
}

export interface StorageDeleteResult {
  deleted: number;
  freedBytes: number;
  /** Targets left behind because the per-request cap was reached. */
  skipped: number;
  errors: string[];
}

async function removePaths(
  bucket: string,
  paths: string[],
  sizeByPath: Map<string, number>,
  result: StorageDeleteResult,
): Promise<void> {
  for (let i = 0; i < paths.length; i += REMOVE_CHUNK) {
    const chunk = paths.slice(i, i + REMOVE_CHUNK);
    const { data, error } = await supabaseServer.storage.from(bucket).remove(chunk);
    if (error) {
      result.errors.push(`${bucket}: ${error.message}`);
      continue;
    }
    result.deleted += data?.length ?? 0;
    for (const removed of data ?? []) {
      const name = (removed as { name?: string }).name ?? '';
      const size = sizeByPath.get(name) ?? sizeByPath.get(chunk.find((p) => p === name) ?? '') ?? 0;
      result.freedBytes += size;
    }
  }
}

/**
 * Delete files from storage.
 *
 * - `paths` given: exactly those objects.
 * - `scope: 'bucket'`: everything inside that bucket.
 * - `scope: 'all'`: everything inside every bucket.
 *
 * Only storage objects are removed; database rows are untouched.
 */
export async function deleteStorageObjects(options: {
  scope: 'objects' | 'bucket' | 'all';
  bucket?: string;
  paths?: string[];
}): Promise<StorageDeleteResult> {
  const result: StorageDeleteResult = { deleted: 0, freedBytes: 0, skipped: 0, errors: [] };

  if (options.scope === 'objects') {
    const bucket = options.bucket;
    const paths = (options.paths ?? []).filter((p) => typeof p === 'string' && p.length > 0 && !p.includes('..'));
    if (!bucket || paths.length === 0) {
      result.errors.push('لا توجد ملفات محددة للحذف');
      return result;
    }
    // Sizes come from the same walk so the caller can report what was freed.
    const walked = await walkBucket(bucket, MAX_OBJECTS_PER_DELETE * 2);
    const sizeByPath = new Map(walked.objects.map((o) => [o.path, o.size]));
    const capped = paths.slice(0, MAX_OBJECTS_PER_DELETE);
    result.skipped = paths.length - capped.length;
    await removePaths(bucket, capped, sizeByPath, result);
    return result;
  }

  const { data: buckets, error } = await supabaseServer.storage.listBuckets();
  if (error) {
    result.errors.push(error.message);
    return result;
  }
  const targets = (buckets ?? [])
    .map((b) => b.name)
    .filter((name) => options.scope === 'all' || name === options.bucket);

  if (targets.length === 0) {
    result.errors.push('الباكِت غير موجود');
    return result;
  }

  let budget = MAX_OBJECTS_PER_DELETE;
  for (const bucket of targets) {
    if (budget <= 0) break;
    const walked = await walkBucket(bucket, budget);
    if (walked.error) result.errors.push(`${bucket}: ${walked.error}`);
    const paths = walked.objects.map((o) => o.path);
    budget -= paths.length;
    await removePaths(bucket, paths, new Map(walked.objects.map((o) => [o.path, o.size])), result);
  }
  return result;
}
