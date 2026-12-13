/**
 * AttenDo — Firebase Cloud Messaging sender (HTTP v1).
 *
 * Two ways to get an OAuth access token, in this order:
 *
 * 1. Service-account key (FCM_SERVICE_ACCOUNT_JSON): a Google service account
 *    JSON, raw or base64, signed locally into an RS256 JWT and exchanged at
 *    oauth2.googleapis.com. This works on any host.
 * 2. Vercel OIDC (the original path): Vercel OIDC token -> Google STS
 *    (Workload Identity Federation) -> impersonate the service account.
 *    Keyless, but only available on Vercel.
 *
 * Env: FCM_PROJECT_ID, plus either FCM_SERVICE_ACCOUNT_JSON or the WIF set
 * (GCP_PROJECT_NUMBER, GCP_WIF_POOL, GCP_WIF_PROVIDER, GCP_SERVICE_ACCOUNT_EMAIL).
 */
import { createSign } from 'node:crypto';
import { supabaseServer } from '@/lib/supabase-server';

const SCOPE = 'https://www.googleapis.com/auth/cloud-platform';

let cached: { token: string; expiresAt: number } | null = null;

function serviceAccount(): { client_email: string; private_key: string } | null {
  const raw = process.env.FCM_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const text = raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const parsed = JSON.parse(text) as { client_email?: string; private_key?: string };
    if (parsed.client_email && parsed.private_key) {
      return { client_email: parsed.client_email, private_key: parsed.private_key };
    }
  } catch {
    // Malformed key: treated as not configured rather than crashing a push.
  }
  return null;
}

export function isFcmConfigured(): boolean {
  if (!process.env.FCM_PROJECT_ID) return false;
  if (serviceAccount()) return true;
  return !!(
    process.env.GCP_PROJECT_NUMBER &&
    process.env.GCP_WIF_POOL &&
    process.env.GCP_WIF_PROVIDER &&
    process.env.GCP_SERVICE_ACCOUNT_EMAIL
  );
}

/** RS256 JWT -> OAuth access token, using the service-account key. */
async function serviceAccountAccessToken(): Promise<string> {
  const sa = serviceAccount();
  if (!sa) throw new Error('FCM service account not configured');
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: 'RS256', typ: 'JWT' });
  const claims = b64({
    iss: sa.client_email,
    scope: SCOPE,
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  });
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(sa.private_key.replace(/\\n/g, '\n')).toString('base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  if (!res.ok) throw new Error(`Service-account token exchange failed: ${res.status} ${await res.text()}`);
  const { access_token } = (await res.json()) as { access_token: string };
  return access_token;
}

async function getAccessToken(): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;

  if (serviceAccount()) {
    const token = await serviceAccountAccessToken();
    cached = { token, expiresAt: Date.now() + 55 * 60_000 };
    return token;
  }

  const { getVercelOidcToken } = await import('@vercel/oidc');
  const oidc = await getVercelOidcToken();

  const audience =
    `//iam.googleapis.com/projects/${process.env.GCP_PROJECT_NUMBER}` +
    `/locations/global/workloadIdentityPools/${process.env.GCP_WIF_POOL}` +
    `/providers/${process.env.GCP_WIF_PROVIDER}`;

  const sts = await fetch('https://sts.googleapis.com/v1/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience,
      scope: SCOPE,
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt',
      subjectToken: oidc,
    }),
  });
  if (!sts.ok) throw new Error(`STS exchange failed: ${sts.status} ${await sts.text()}`);
  const { access_token: federated } = (await sts.json()) as { access_token: string };

  const sa = encodeURIComponent(process.env.GCP_SERVICE_ACCOUNT_EMAIL!);
  const imp = await fetch(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${sa}:generateAccessToken`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${federated}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: [SCOPE], lifetime: '3600s' }),
    },
  );
  if (!imp.ok) throw new Error(`Impersonation failed: ${imp.status} ${await imp.text()}`);
  const { accessToken } = (await imp.json()) as { accessToken: string };
  cached = { token: accessToken, expiresAt: Date.now() + 55 * 60_000 };
  return accessToken;
}

export interface FcmPayload {
  title: string;
  body: string;
  link?: string;
  type?: string;
  id?: string;
}

async function sendOne(
  accessToken: string,
  target: { token: string } | { topic: string },
  p: FcmPayload,
): Promise<'ok' | 'invalid' | 'error'> {
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${process.env.FCM_PROJECT_ID}/messages:send`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          ...target,
          // Data-only: the Android app builds the notification itself (channel, tap -> deep link).
          data: {
            kind: 'user',
            title: p.title,
            body: p.body,
            link: p.link || '',
            type: p.type || 'system',
            nid: p.id || '',
          },
          android: { priority: 'HIGH', ttl: '86400s' },
        },
      }),
    },
  );
  if (res.ok) return 'ok';
  const txt = await res.text();
  if (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(txt)) return 'invalid';
  console.error('[fcm] send failed', res.status, txt.slice(0, 300));
  return 'error';
}

/** Push to every registered device of a user. Removes tokens FCM says are dead. */
export async function pushFcmToUser(userId: string, p: FcmPayload): Promise<{ sent: number; devices: number }> {
  if (!isFcmConfigured()) return { sent: 0, devices: 0 };
  const { data: rows } = await supabaseServer.from('device_tokens').select('token').eq('user_id', userId);
  const tokens = (rows || []).map((r: { token: string }) => r.token);
  if (tokens.length === 0) return { sent: 0, devices: 0 };
  const at = await getAccessToken();
  let sent = 0;
  for (const token of tokens) {
    const r = await sendOne(at, { token }, p);
    if (r === 'ok') sent++;
    else if (r === 'invalid') await supabaseServer.from('device_tokens').delete().eq('token', token);
  }
  return { sent, devices: tokens.length };
}

/** Broadcast to every installed app (topic "announcements"). */
export async function pushFcmTopic(topic: string, p: FcmPayload): Promise<boolean> {
  if (!isFcmConfigured()) return false;
  const at = await getAccessToken();
  return (await sendOne(at, { topic }, p)) === 'ok';
}

/** Push to one specific device token. Returns 'invalid' when FCM says the token is dead. */
export async function pushFcmToToken(token: string, p: FcmPayload): Promise<'ok' | 'invalid' | 'error' | 'off'> {
  if (!isFcmConfigured()) return 'off';
  try { return await sendOne(await getAccessToken(), { token }, p); } catch (e) { console.error('[fcm] token push', (e as Error).message); return 'error'; }
}
