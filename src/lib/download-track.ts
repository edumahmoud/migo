
// Shared helpers for the downloads section: bot detection and a coarse OS / browser name from the user agent.

const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|discord|slack|skype|curl|wget|python|httpclient|okhttp|headless|lighthouse|pingdom|uptime|monitor|scan|fetch/i;

export function isBot(ua: string): boolean {
  return !ua || BOT_RE.test(ua);
}

export function parseOs(ua: string, touch = false): string {
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/Macintosh|Mac OS X/i.test(ua)) return touch ? 'iOS' : 'macOS'; // iPadOS reports a Mac user agent
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Other';
}

export function parseBrowser(ua: string): string {
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/OPR\/|Opera/i.test(ua)) return 'Opera';
  if (/SamsungBrowser/i.test(ua)) return 'Samsung Internet';
  if (/FxiOS|Firefox/i.test(ua)) return 'Firefox';
  if (/CriOS|Chrome/i.test(ua)) return 'Chrome';
  if (/Safari/i.test(ua)) return 'Safari';
  return 'Other';
}


export const geoVal = (v: string | null): string | null => {
  if (!v) return null;
  try { return decodeURIComponent(v).slice(0, 60); } catch { return v.slice(0, 60); }
};

/**
 * Where an APK download came from: the download site, or the app's own update
 * button. Anything else falls back to `site`, because that is the only path the
 * public buttons take.
 */
export const DOWNLOAD_SOURCES = ['site', 'app'] as const;
export type DownloadSource = (typeof DOWNLOAD_SOURCES)[number];

export function normalizeDownloadSource(value: unknown): DownloadSource {
  const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (DOWNLOAD_SOURCES as readonly string[]).includes(v) ? (v as DownloadSource) : 'site';
}

/**
 * What counts as an APK download.
 *
 * A row is written when someone clicks the download link and the route 302s to the file, so the row
 * proves a click, never a finished download. What it can prove is intent to install: the click came
 * from the site's own button (`src=site`, not the app's update beacon) and the browser reported
 * Android, because an APK installs nowhere else. Our own testing arrives from desktop and iOS user
 * agents and from the US, and it falls out under this rule — which is the point of the rule.
 */
export const APK_DOWNLOAD_SOURCE = 'site';
export const APK_DOWNLOAD_OS = 'Android';

export function isCountedApkDownload(row: { source?: string | null; os?: string | null }): boolean {
  return row.source === APK_DOWNLOAD_SOURCE && row.os === APK_DOWNLOAD_OS;
}
