/**
 * How many times the app's APK was downloaded, read from the public releases of
 * `edumahmoud/attendo-releases` on GitHub.
 *
 * Only the APK asset counts. Every release also carries `version.json`, which the
 * installed app fetches to check for updates — those hits are not downloads and
 * are far more numerous, so counting every asset would inflate the number.
 *
 * GitHub counts downloads, not people: one person who installs on three phones,
 * or re-downloads after a reset, counts three times. The admin card says so.
 *
 * The numbers are cached for ten minutes and never fail the page: if GitHub is
 * slow or rate-limits us, the card shows a dash instead of a stale claim.
 */

const REPO = 'edumahmoud/attendo-releases';
const TTL_MS = 10 * 60 * 1000;
const API = `https://api.github.com/repos/${REPO}/releases?per_page=100`;

export type DownloadStats = {
  /** Every asset download across every release. */
  total: number;
  /** The newest published release's tag, e.g. `v1.4.0`. */
  latest_version: string | null;
  /** Downloads of the newest release only. */
  latest_downloads: number;
  latest_published_at: string | null;
  /** When these numbers were read from GitHub. */
  checked_at: string;
};

export type GhAsset = { name?: string; download_count?: number };
export type GhRelease = {
  tag_name?: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  assets?: GhAsset[];
};

let cache: { at: number; value: DownloadStats | null } = { at: 0, value: null };

const isApk = (asset: GhAsset) => (asset.name ?? '').toLowerCase().endsWith('.apk');
const apkDownloads = (assets: GhAsset[] | undefined) =>
  (assets ?? []).filter(isApk).reduce((sum, a) => sum + (a.download_count ?? 0), 0);

export function summarizeReleases(releases: GhRelease[]): DownloadStats {
  const published = releases.filter((r) => !r.draft && !r.prerelease);
  let total = 0;
  for (const release of published) total += apkDownloads(release.assets);
  const latest = published[0] ?? null;
  const latestDownloads = apkDownloads(latest?.assets);
  return {
    total,
    latest_version: latest?.tag_name ?? null,
    latest_downloads: latestDownloads,
    latest_published_at: latest?.published_at ?? null,
    checked_at: new Date().toISOString(),
  };
}

/** The current counts, or null when GitHub could not be read. Cached 10 minutes. */
export async function getDownloadStats(): Promise<DownloadStats | null> {
  if (Date.now() - cache.at < TTL_MS) return cache.value;

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'AttenDo-admin',
    };
    const token = process.env.GITHUB_RELEASES_TOKEN;
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(API, {
      headers,
      signal: AbortSignal.timeout(5000),
      cache: 'no-store',
    });
    if (!res.ok) {
      console.error('[downloads] GitHub responded', res.status);
      cache = { at: Date.now(), value: null };
      return null;
    }
    const releases = (await res.json()) as GhRelease[];
    const value = summarizeReleases(Array.isArray(releases) ? releases : []);
    cache = { at: Date.now(), value };
    return value;
  } catch (error) {
    console.error('[downloads] GitHub read failed:', error instanceof Error ? error.message : error);
    cache = { at: Date.now(), value: null };
    return null;
  }
}
