/**
 * Daily gateway fee drain.
 *
 * Vercel ran this from vercel.json's crons list; that file does nothing off
 * Vercel. Netlify scheduled functions replace it: this runs once a day at
 * 03:00 UTC and calls the same API route the Vercel cron called, with the
 * same bearer token, so the route itself does not change.
 *
 * The route authenticates with CRON_SECRET, which must be set in the site's
 * environment variables.
 */
export default async () => {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL || '';
  const secret = process.env.CRON_SECRET || '';
  if (!base) {
    console.error('[cron] gateway-fee-drain: no site URL in the environment');
    return new Response('no site url', { status: 500 });
  }
  const url = `${base.replace(/\/+$/, '')}/api/cron/gateway-fee-drain`;
  const res = await fetch(url, {
    method: 'GET',
    headers: secret ? { Authorization: `Bearer ${secret}` } : {},
  });
  const body = await res.text();
  console.log(`[cron] gateway-fee-drain ${url} -> ${res.status} ${body.slice(0, 500)}`);
  return new Response(body, { status: res.status });
};

export const config = {
  // 03:00 every day, matching the Vercel cron entry it replaces.
  schedule: '0 3 * * *',
};
