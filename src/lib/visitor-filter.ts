/**
 * Is this visit a real person?
 *
 * Two signals decide: the user-agent and the network the request came from.
 * Nothing here is stored: the verdict and a short reason go on the visit row, and
 * the user-agent and IP are thrown away with the request as before.
 *
 * The filter errs towards counting. Two things are left out: a bot — a crawler,
 * a link preview, a script, a headless browser, or a request with no browser
 * user-agent — and a request from a datacenter network, which is where Vercel's
 * own fetches, crawlers that hide their name and our test browser all come from.
 * A visit it cannot judge is marked `unverified` and counted.
 */

export type VisitorVerdict = {
  filtered: boolean;
  /** Why it was filtered, or why it could not be judged. Null when it is a plain visit. */
  reason: string | null;
};

/**
 * Automated clients that announce themselves. Anything matching is a crawler, a
 * link preview, a monitoring probe or a headless browser.
 */
const BOT_PATTERNS: { re: RegExp; reason: string }[] = [
  // Search and SEO crawlers.
  { re: /googlebot|bingbot|yandex(bot)?|baiduspider|duckduckbot|slurp|sogou|exabot|ia_archiver/i, reason: 'crawler' },
  // SEO and marketing auditors.
  { re: /ahrefs|semrush|mj12bot|dotbot|petalbot|dataforseo|screaming\s?frog|seo\s?audit/i, reason: 'seo-bot' },
  // Link previews: what a chat app fetches when someone pastes a link.
  { re: /whatsapp|telegrambot|facebookexternalhit|facebookcatalog|twitterbot|linkedinbot|slackbot|discordbot|embedly|pinterest|redditbot|skypeuripreview|vkshare|w3c_validator|iframely/i, reason: 'link-preview' },
  // Uptime monitors and synthetic checks.
  { re: /uptime|pingdom|statuscake|newrelic|datadog|site24x7|lighthouse|gtmetrix|pagespeed|checkly/i, reason: 'monitor' },
  // Generic automation: scripting libraries and headless browsers.
  { re: /bot\b|crawler|spider|scraper|headlesschrome|phantomjs|puppeteer|playwright|selenium|curl\/|wget\/|python-requests|python-urllib|go-http-client|java\/|okhttp|axios\/|node-fetch|undici|libwww-perl|httpclient|postmanruntime|insomnia/i, reason: 'automation' },
  // Vercel's own fetches (link previews, deployment checks).
  { re: /^vercel|vercel-screenshot/i, reason: 'platform-fetch' },
];

/** A user-agent this short, or one with no browser token at all, is not a browser. */
const BROWSER_TOKENS = /mozilla|opera|chrome|safari|firefox|edg\/|samsungbrowser|ucbrowser/i;

export function botReason(userAgent: string | null): string | null {
  const ua = (userAgent ?? '').trim();
  if (!ua) return 'no-user-agent';
  // A client that names itself comes first: `WhatsApp/2.23` is a link preview,
  // not an anonymous browser.
  for (const { re, reason } of BOT_PATTERNS) {
    if (re.test(ua)) return reason;
  }
  if (!BROWSER_TOKENS.test(ua)) return 'not-a-browser';
  return null;
}

/**
 * The first public address in the chain. Vercel puts the real client first in
 * `x-forwarded-for`.
 */
export function clientAddress(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for');
  const first = (forwarded ?? '').split(',')[0]?.trim();
  if (first) return first;
  return headers.get('x-real-ip')?.trim() || null;
}

type Lookup = { hosting: boolean; org: string | null };
const cache = new Map<string, { at: number; value: Lookup | null }>();
const TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 500;

const isPrivate = (ip: string) =>
  /^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd][0-9a-f]{2}:)/i.test(ip);

/**
 * Ask a free IP database whether the address belongs to a hosting provider.
 *
 * ip-api.com: no key, no cost, 45 lookups a minute. Results are cached for six
 * hours per address, so the limit only matters on a traffic spike. If it is ever
 * unavailable we keep the visit and mark it unverified rather than guessing.
 */
async function lookupHosting(ip: string): Promise<Lookup | null> {
  const hit = cache.get(ip);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  try {
    const res = await fetch(
      `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,hosting,org,as`,
      { signal: AbortSignal.timeout(1200), cache: 'no-store' },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { status?: string; hosting?: boolean; org?: string; as?: string };
    if (body.status !== 'success') return null;
    const value: Lookup = { hosting: body.hosting === true, org: body.org || body.as || null };
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(ip, { at: Date.now(), value });
    return value;
  } catch {
    return null;
  }
}

/** Judge one visit. Never throws: an unreadable signal becomes `unverified`. */
export async function classifyVisitor(userAgent: string | null, ip: string | null): Promise<VisitorVerdict> {
  const bot = botReason(userAgent);
  if (bot) return { filtered: true, reason: bot };

  if (!ip) return { filtered: false, reason: 'unverified' };
  if (isPrivate(ip)) return { filtered: false, reason: 'unverified' };

  const lookup = await lookupHosting(ip);
  if (!lookup) return { filtered: false, reason: 'unverified' };
  // A datacenter address is not a person looking at the site. Vercel's own
  // fetches, our test browser and every crawler that hides its name come from
  // one, and they were showing up as New York, San Jose and Seattle visits
  // (11 Dec). They are left out of the count now, not just marked.
  if (lookup.hosting) return { filtered: true, reason: 'datacenter' };
  return { filtered: false, reason: null };
}
