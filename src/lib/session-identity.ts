/**
 * Session identity — the pure part.
 *
 * A Supabase access token names its own session: the JWT carries a `session_id`
 * claim. That is the only thing needed to answer "is this request coming from the
 * session the account is currently open on?", so nothing has to be invented and
 * the client cannot choose its own session id.
 *
 * The decisions live here so they can be tested without a database; the database
 * side is in session-registry.ts and supabase/migrations/v272_session_identity.sql.
 */

import type { NextRequest } from 'next/server';

/** What the server decided to do with a session, as the database reported it. */
export type SessionOutcome =
  | 'same'            // this session was already known (refresh, second tab)
  | 'registered'      // no other session was open: it is now the active one
  | 'replaced'        // the same device signed in again; the old session was retired
  | 'takeover'        // the previous session was abandoned (stale); this one took over
  | 'conflict-logged' // another device is open; recorded, and allowed while not enforcing
  | 'refused'         // another device is open and enforcement is on
  | 'revoked'         // this session was ended (sign-out or from the devices screen)
  | 'invalid';

export type SessionVerdict = 'allow' | 'allow-and-log' | 'refuse';

export type SessionMode = 'off' | 'log' | 'enforce';

/** Claims we read out of the access token. */
export interface TokenClaims {
  /** Supabase's own session id for this token. */
  sessionId: string | null;
  /** Issue time, unix seconds. */
  issuedAt: number | null;
}

function decodeBase64Url(segment: string): string | null {
  try {
    const base = segment.replace(/-/g, '+').replace(/_/g, '/');
    // JWTs drop the '=' padding; atob needs it back before it will decode.
    const padded = base + '='.repeat((4 - (base.length % 4)) % 4);
    return atob(padded);
  } catch {
    return null;
  }
}

/**
 * The `session_id` and `iat` claims of an access token.
 *
 * The token has already been verified by Supabase (`auth.getUser`) before anything
 * here reads it; this only parses the payload. A token we cannot parse yields nulls,
 * which every caller treats as "no opinion" rather than as a failure.
 */
export function readTokenClaims(token: string | null | undefined): TokenClaims {
  if (!token) return { sessionId: null, issuedAt: null };
  const payload = token.split('.')[1];
  if (!payload) return { sessionId: null, issuedAt: null };
  const json = decodeBase64Url(payload);
  if (!json) return { sessionId: null, issuedAt: null };
  try {
    const parsed = JSON.parse(json) as { session_id?: unknown; iat?: unknown };
    return {
      sessionId: typeof parsed.session_id === 'string' && parsed.session_id ? parsed.session_id : null,
      issuedAt: typeof parsed.iat === 'number' ? parsed.iat : null,
    };
  } catch {
    return { sessionId: null, issuedAt: null };
  }
}

/**
 * The access token behind a request: the Authorization header first (the app and
 * most API calls), then the Supabase session cookie (server-rendered requests).
 */
export function readAccessToken(request: NextRequest): string | null {
  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) return authHeader.substring(7) || null;

  // Supabase splits a session cookie that outgrows the 4KB cookie limit into
  // `sb-<ref>-auth-token.0`, `.1`, … A server-rendered request carries those, so
  // matching only the unsuffixed name would quietly skip the check on every page
  // load. Collect the chunks and put them back in order.
  const chunks: Array<{ index: number; value: string }> = [];
  for (const cookie of request.cookies.getAll()) {
    const match = /^sb-.+-auth-token(?:\.(\d+))?$/.exec(cookie.name);
    if (!match) continue;
    chunks.push({ index: match[1] ? Number(match[1]) : 0, value: cookie.value });
  }
  if (chunks.length === 0) return null;
  const raw = chunks.sort((a, b) => a.index - b.index).map((c) => c.value).join('');
  try {
    const decoded = raw.startsWith('base64-') ? atob(raw.slice(7)) : raw;
    const parsed = JSON.parse(decoded) as { access_token?: string } | Array<{ access_token?: string }>;
    const candidate = Array.isArray(parsed) ? parsed[0]?.access_token : parsed.access_token;
    if (candidate) return candidate;
  } catch {
    // Not the session cookie shape we expect; ignore it.
  }
  return null;
}

/**
 * What to do with a session, given the policy mode and what the database said.
 *
 * `outcome === null` means the registry could not answer (database error, or a
 * token without a session id). That is always "allow": a session check must never
 * be the reason someone cannot reach their account.
 */
export function sessionVerdict(mode: SessionMode, outcome: SessionOutcome | null): SessionVerdict {
  if (!outcome) return 'allow';
  if (mode === 'off') return 'allow';
  if (outcome === 'refused' || outcome === 'revoked') return mode === 'enforce' ? 'refuse' : 'allow-and-log';
  if (outcome === 'conflict-logged') return 'allow-and-log';
  return 'allow';
}

/** The message a refused device sees. Plain, and it says what to do next. */
export const SESSION_CONFLICT_MESSAGE =
  'حسابك مفتوح على جهاز آخر الآن. اقفل الجلسة من الجهاز التاني الأول، أو من شاشة «أجهزتي»، وبعدين سجّل الدخول من هنا.';
