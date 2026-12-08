import JSZip from 'jszip';
import { PRIVATE_BUCKETS, parsePublicStorageUrl } from '@/lib/file-paths';

/**
 * SCORM export: lesson HTML keeps the stored file links, and those links now
 * point at private buckets (`/api/files/serve?bucket=…&path=…`, or the older
 * public storage URLs from before the buckets were locked down). They need a
 * signed-in session, so a package opened inside an LMS showed broken images.
 *
 * This module copies every referenced private file into the package and
 * rewrites the HTML to relative paths, which keeps the package self-contained
 * and portable: it works from any origin, with no session and no platform.
 */

export interface AssetRef {
  bucket: string;
  path: string;
}

export interface SkippedAsset {
  /** The reference exactly as it appears in the lesson HTML. */
  url: string;
  /** `bucket/path` of the file, when the reference could be parsed. */
  location: string;
  reason: string;
}

export interface InlineAssetsReport {
  inlined: number;
  bytes: number;
  /** Files that should have been copied but were not; their links stayed as stored. */
  skipped: SkippedAsset[];
  /** `<a href>` links to private files, left as stored on purpose. */
  linked: SkippedAsset[];
}

export type AssetDownloader = (bucket: string, path: string) => Promise<Uint8Array>;

export interface InlineAssetsOptions {
  /** Path from the HTML file's own folder back to the package root: '' or '../'. */
  assetPrefix: string;
  /** Shared by every lesson of one package so an image is stored only once. */
  cache?: Map<string, string>;
  /** Shared running total of copied bytes, so the package-wide ceiling holds across lessons. */
  budget?: { bytes: number };
  download?: AssetDownloader;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

/** Per-file ceiling; lesson uploads are capped at 10 MB, this leaves headroom. */
export const DEFAULT_MAX_FILE_BYTES = 15 * 1024 * 1024;
/**
 * Package ceiling for copied media. Vercel caps a serverless function response
 * at 4.5 MB, so the ZIP itself has to stay under that or the download fails
 * outright; the rest of the budget goes to the lesson HTML and the manifest.
 */
export const DEFAULT_MAX_TOTAL_BYTES = 3.5 * 1024 * 1024;

const ATTRIBUTE_PATTERN = /\b(src|href|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

export function emptyInlineAssetsReport(): InlineAssetsReport {
  return { inlined: 0, bytes: 0, skipped: [], linked: [] };
}

export function mergeInlineAssetsReports(target: InlineAssetsReport, addition: InlineAssetsReport): void {
  target.inlined += addition.inlined;
  target.bytes += addition.bytes;
  target.skipped.push(...addition.skipped);
  target.linked.push(...addition.linked);
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/&amp;/g, '&');
}

/**
 * Recognises a reference to a private bucket: the serving route (absolute or
 * relative, including its legacy `?u=` form) and the old public storage URL.
 */
export function parsePrivateAssetRef(raw: string): AssetRef | null {
  const value = normalizeUrl(raw);
  if (!value) return null;

  const legacy = parsePublicStorageUrl(value);
  if (legacy && PRIVATE_BUCKETS.has(legacy.bucket)) {
    return legacy.path.includes('..') ? null : { bucket: legacy.bucket, path: legacy.path };
  }

  let url: URL;
  try {
    url = new URL(value, 'https://package.invalid');
  } catch {
    return null;
  }
  if (!url.pathname.endsWith('/api/files/serve')) return null;

  const served = url.searchParams.get('u');
  if (served) {
    const parsed = parsePublicStorageUrl(served);
    if (!parsed || !PRIVATE_BUCKETS.has(parsed.bucket) || parsed.path.includes('..')) return null;
    return { bucket: parsed.bucket, path: parsed.path };
  }

  const bucket = url.searchParams.get('bucket') ?? '';
  const path = url.searchParams.get('path') ?? '';
  if (!PRIVATE_BUCKETS.has(bucket) || !path || path.includes('..')) return null;
  return { bucket, path };
}

function tagBefore(html: string, index: number): string {
  const start = html.lastIndexOf('<', index);
  if (start === -1) return '';
  const match = /^<([a-zA-Z0-9]+)/.exec(html.slice(start, index));
  return match ? match[1].toLowerCase() : '';
}

function assetFileName(path: string, used: Set<string>): string {
  const base = path.split('/').pop() ?? '';
  // Keep the extension so browsers and LMS players still sniff the type; the
  // stem is transliterated away, so an Arabic or spaced name becomes `file.png`
  // rather than a hidden dotfile such as `.png`.
  const extensionMatch = base.match(/\.[a-zA-Z0-9]{1,8}$/);
  const extension = extensionMatch ? extensionMatch[0].toLowerCase() : '';
  const stem = (extension ? base.slice(0, -extension.length) : base)
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '')
    .slice(-80);
  const name = `${stem || 'file'}${extension || '.bin'}`;

  let candidate = name;
  let counter = 2;
  while (used.has(candidate)) {
    candidate = name.replace(/(\.[a-z0-9]+)$/i, `-${counter}$1`);
    counter += 1;
  }
  used.add(candidate);
  return candidate;
}

async function downloadFromStorage(bucket: string, path: string): Promise<Uint8Array> {
  // Imported lazily so the module stays usable from tests and scripts that do
  // not boot a Next.js request context.
  const { supabaseServer } = await import('@/lib/supabase-server');
  const { data, error } = await supabaseServer.storage.from(bucket).download(path);
  if (error || !data) throw new Error(error?.message || 'storage download failed');
  return new Uint8Array(await data.arrayBuffer());
}

interface AttributeMatch {
  raw: string;
  attribute: string;
  tag: string;
}

function collectAttributeMatches(html: string): AttributeMatch[] {
  const matches: AttributeMatch[] = [];
  for (const match of html.matchAll(ATTRIBUTE_PATTERN)) {
    const attribute = (match[1] ?? '').toLowerCase();
    const raw = match[2] ?? match[3] ?? '';
    if (!parsePrivateAssetRef(raw)) continue;
    matches.push({ raw, attribute, tag: tagBefore(html, match.index ?? 0) });
  }
  return matches;
}

/**
 * Copies every private-bucket file the HTML references into `zip` under
 * `assets/` and rewrites those references to relative paths.
 */
export async function inlinePrivateAssets(
  zip: JSZip,
  html: string,
  options: InlineAssetsOptions,
): Promise<{ html: string; report: InlineAssetsReport }> {
  const report = emptyInlineAssetsReport();
  const cache = options.cache ?? new Map<string, string>();
  const download = options.download ?? downloadFromStorage;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  const budget = options.budget ?? { bytes: 0 };

  const matches = collectAttributeMatches(html);
  if (matches.length === 0) return { html, report };

  const usedNames = new Set(cache.values());
  const replacements = new Map<string, string>();
  const seenLocations = new Set<string>();

  for (const match of matches) {
    const ref = parsePrivateAssetRef(match.raw);
    if (!ref) continue;
    const location = `${ref.bucket}/${ref.path}`;

    if (match.tag === 'a') {
      report.linked.push({
        url: match.raw,
        location,
        reason: 'رابط تنزيل جوه الدرس، مش صورة — سيبناه زي ما هو ومش متحط في الحزمة',
      });
      continue;
    }

    const cached = cache.get(location);
    if (cached) {
      replacements.set(normalizeUrl(match.raw), `${options.assetPrefix}assets/${cached}`);
      continue;
    }
    if (seenLocations.has(location)) continue;
    seenLocations.add(location);

    if (budget.bytes >= maxTotalBytes) {
      report.skipped.push({
        url: match.raw,
        location,
        reason: `الحزمة وصلت للحد الأقصى ${(maxTotalBytes / 1048576).toFixed(1)}MB قبل الملف ده`,
      });
      continue;
    }

    try {
      const bytes = await download(ref.bucket, ref.path);
      if (bytes.byteLength > maxFileBytes) {
        report.skipped.push({
          url: match.raw,
          location,
          reason: `حجم الملف ${(bytes.byteLength / 1048576).toFixed(1)}MB أكبر من الحد ${(maxFileBytes / 1048576).toFixed(0)}MB`,
        });
        continue;
      }
      if (budget.bytes + bytes.byteLength > maxTotalBytes) {
        report.skipped.push({
          url: match.raw,
          location,
          reason: `تجاوز حد حجم الحزمة ${(maxTotalBytes / 1048576).toFixed(0)}MB`,
        });
        continue;
      }

      const name = assetFileName(ref.path, usedNames);
      zip.file(`assets/${name}`, bytes);
      cache.set(location, name);
      budget.bytes += bytes.byteLength;
      report.inlined += 1;
      report.bytes += bytes.byteLength;
      replacements.set(normalizeUrl(match.raw), `${options.assetPrefix}assets/${name}`);
    } catch (error) {
      report.skipped.push({
        url: match.raw,
        location,
        reason: `تعذر تنزيل الملف: ${error instanceof Error ? error.message : 'unknown error'}`,
      });
    }
  }

  if (replacements.size === 0) return { html, report };

  const rewritten = html.replace(ATTRIBUTE_PATTERN, (full, attribute: string, doubleQuoted?: string, singleQuoted?: string) => {
    const raw = doubleQuoted ?? singleQuoted ?? '';
    const replacement = replacements.get(normalizeUrl(raw));
    if (!replacement) return full;
    const quote = singleQuoted !== undefined ? "'" : '"';
    return `${attribute}=${quote}${replacement}${quote}`;
  });

  return { html: rewritten, report };
}

/** The text of `export-report.txt`, written into a package when something was left out. */
export function formatInlineAssetsReport(report: InlineAssetsReport): string {
  const lines: string[] = [];
  lines.push('تقرير تصدير حزمة SCORM');
  lines.push(`تم نسخ ${report.inlined} ملف داخل الحزمة (${(report.bytes / 1048576).toFixed(2)} ميجابايت).`);

  if (report.skipped.length > 0) {
    lines.push('');
    lines.push('ملفات لم يتم نسخها — الروابط الأصلية سيبتت زي ما هي في الدرس:');
    for (const item of report.skipped) {
      lines.push(`- ${item.location}`);
      lines.push(`  السبب: ${item.reason}`);
      lines.push(`  الرابط الأصلي: ${item.url}`);
    }
  }

  if (report.linked.length > 0) {
    lines.push('');
    lines.push('روابط تنزيل سيبتت زي ما هي (مش صور، مش متحط في الحزمة):');
    for (const item of report.linked) {
      lines.push(`- ${item.location} — ${item.url}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
