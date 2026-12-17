import crypto from 'node:crypto';

/**
 * Short-lived playback tokens for /api/files/play.
 *
 * A token names one storage object and the user it was minted for, and dies
 * after `ttl` seconds. The player URL a browser holds therefore carries no
 * storage link at all: only our own route and an opaque, expiring token.
 */

export interface PlayTokenPayload {
  /** bucket */
  b: string;
  /** path inside the bucket */
  p: string;
  /** user the token was minted for */
  u: string;
  /** expiry, seconds since epoch */
  e: number;
}

/** The play token has its own key. It must never borrow the database's master key. */
function secret(): string | null {
  const own = process.env.PLAY_TOKEN_SECRET;
  return own && own.length >= 32 ? own : null;
}

/** False when PLAY_TOKEN_SECRET is missing or too short; playback then refuses rather than guess. */
export function playTokenConfigured(): boolean {
  return secret() !== null;
}

function sign(body: string): string {
  return crypto.createHmac('sha256', secret() ?? '').update(body).digest('base64url');
}

export function mintPlayToken(
  bucket: string,
  path: string,
  userId: string,
  ttlSeconds = 60
): string | null {
  const key = secret();
  if (!key) return null;
  const payload: PlayTokenPayload = {
    b: bucket,
    p: path,
    u: userId,
    e: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

export function verifyPlayToken(token: string): PlayTokenPayload | null {
  if (!secret()) return null;
  const dot = token.lastIndexOf('.');
  if (dot <= 0) return null;
  const body = token.slice(0, dot);
  const given = token.slice(dot + 1);
  const expected = sign(body);
  if (given.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PlayTokenPayload;
    if (!payload || typeof payload.b !== 'string' || typeof payload.p !== 'string') return null;
    if (typeof payload.u !== 'string' || typeof payload.e !== 'number') return null;
    if (payload.e * 1000 < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
