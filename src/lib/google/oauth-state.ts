// ============================================================
// Google OAuth `state`: signed, single-use, session-bound
// ============================================================
// The callback used to take the raw user id in `state` and store Google
// tokens for it with no authentication at all, so anyone could attach their
// own Google account's tokens to another user's row. State is now a signed
// token carrying the user id, a nonce and a short expiry, and the nonce must
// be claimed exactly once before tokens are stored.
// ============================================================

import { createHmac, randomBytes, timingSafeEqual, createHash } from 'node:crypto';

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export interface OAuthStatePayload {
  uid: string;
  n: string;
  exp: number;
}

export interface OAuthStateStore {
  /** Persists a fresh nonce for a user. Throws if it could not be stored. */
  save: (nonce: string, userId: string, expiresAt: string) => Promise<void>;
  /** Atomically claims the nonce. Returns true only for the first caller. */
  claim: (nonce: string) => Promise<boolean>;
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/**
 * Signing key. A dedicated OAUTH_STATE_SECRET is preferred; without one we
 * derive a server-only key from the service-role key, which never leaves the
 * server, so a client still cannot forge state.
 */
function getSigningKey(): string {
  const dedicated = process.env.OAUTH_STATE_SECRET;
  if (dedicated && dedicated.length >= 32) return dedicated;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceKey) {
    throw new Error('Cannot sign OAuth state: no OAUTH_STATE_SECRET and no SUPABASE_SERVICE_ROLE_KEY');
  }
  return createHash('sha256').update(`google-oauth-state:${serviceKey}`).digest('hex');
}

function sign(data: string): string {
  return createHmac('sha256', getSigningKey()).update(data).digest('base64url');
}

export function createStateToken(userId: string, nonce: string, expiresAtMs: number = Date.now() + OAUTH_STATE_TTL_MS): string {
  const payload: OAuthStatePayload = { uid: userId, n: nonce, exp: expiresAtMs };
  const body = base64url(JSON.stringify(payload));
  return `${body}.${sign(body)}`;
}

export type StateVerification =
  | { ok: true; payload: OAuthStatePayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' };

/** Verifies signature and expiry. Does not consume the nonce. */
export function verifyStateToken(token: string | null | undefined, nowMs: number = Date.now()): StateVerification {
  if (!token) return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' };

  const [body, signature] = parts;
  const expected = sign(body);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'bad_signature' };

  let payload: OAuthStatePayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as OAuthStatePayload;
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  if (!payload || typeof payload.uid !== 'string' || typeof payload.n !== 'string' || typeof payload.exp !== 'number') {
    return { ok: false, reason: 'malformed' };
  }
  if (payload.exp <= nowMs) return { ok: false, reason: 'expired' };

  return { ok: true, payload };
}

/** Creates a state token and records its nonce so it can only be used once. */
export async function issueOAuthState(userId: string, store: OAuthStateStore): Promise<string> {
  const nonce = randomBytes(24).toString('base64url');
  const expiresAtMs = Date.now() + OAUTH_STATE_TTL_MS;
  await store.save(nonce, userId, new Date(expiresAtMs).toISOString());
  return createStateToken(userId, nonce, expiresAtMs);
}

export type StateConsumeResult =
  | { ok: true; userId: string }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'already_used' | 'user_mismatch' };

/**
 * Full check for the callback: valid signature, unexpired, unused, and issued
 * for the same user the request is authenticated as.
 */
export async function consumeOAuthState(
  token: string | null | undefined,
  authenticatedUserId: string,
  store: OAuthStateStore
): Promise<StateConsumeResult> {
  const verified = verifyStateToken(token);
  if (!verified.ok) return verified;

  if (verified.payload.uid !== authenticatedUserId) return { ok: false, reason: 'user_mismatch' };

  const claimed = await store.claim(verified.payload.n);
  if (!claimed) return { ok: false, reason: 'already_used' };

  return { ok: true, userId: verified.payload.uid };
}
