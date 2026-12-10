/**
 * Session registry — the database side of session identity.
 *
 * Reads the policy and the account's current session, registers a session when the
 * server first sees it, stamps activity, and ends sessions. Everything here fails
 * open: a database error is reported as "no opinion" so a session check can never
 * lock a real person out of their account.
 *
 * The rules themselves are in the database (v272_session_identity.sql) so two
 * logins racing cannot both become "the" session.
 */

import type { NextRequest } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { describeRequestDevice } from '@/lib/audit-context';
import {
  readAccessToken,
  readTokenClaims,
  sessionVerdict,
  type SessionMode,
  type SessionOutcome,
  type SessionVerdict,
} from '@/lib/session-identity';

interface SessionPolicy {
  enforcement: SessionMode;
  maxActiveSessions: number;
  staleAfterMinutes: number;
}

const DEFAULT_POLICY: SessionPolicy = { enforcement: 'log', maxActiveSessions: 1, staleAfterMinutes: 60 };

let policyCache: { value: SessionPolicy; at: number } | null = null;
const POLICY_TTL_MS = 60_000;

/** The policy row, cached for a minute. A database error keeps the last known value. */
export async function getSessionPolicy(): Promise<SessionPolicy> {
  if (policyCache && Date.now() - policyCache.at < POLICY_TTL_MS) return policyCache.value;
  try {
    const { data, error } = await supabaseServer
      .from('session_policy')
      .select('enforcement, max_active_sessions, stale_after_minutes')
      .maybeSingle();
    if (error || !data) return policyCache?.value ?? DEFAULT_POLICY;
    const row = data as { enforcement?: string; max_active_sessions?: number; stale_after_minutes?: number };
    const mode: SessionMode = row.enforcement === 'off' || row.enforcement === 'enforce' ? row.enforcement : 'log';
    const value: SessionPolicy = {
      enforcement: mode,
      maxActiveSessions: Number(row.max_active_sessions ?? 1),
      staleAfterMinutes: Number(row.stale_after_minutes ?? 60),
    };
    policyCache = { value, at: Date.now() };
    return value;
  } catch {
    return policyCache?.value ?? DEFAULT_POLICY;
  }
}

/** Drop the cached policy (tests, and any admin action that changes it). */
export function forgetSessionPolicy(): void {
  policyCache = null;
}

/**
 * Register the session behind this request.
 *
 * Returns the outcome the database reported, or null when it could not answer.
 * Never throws.
 */
export async function registerRequestSession(request: NextRequest, userId: string): Promise<SessionOutcome | null> {
  try {
    const claims = readTokenClaims(readAccessToken(request));
    if (!claims.sessionId) return null;
    const device = describeRequestDevice(request);
    const label = [device.client === 'android' ? 'تطبيق أندرويد' : 'متصفح', device.os, device.browser]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 120);
    const { data, error } = await supabaseServer.rpc('session_register', {
      p_user: userId,
      p_session: claims.sessionId,
      p_device: device.deviceId,
      p_label: label || null,
      p_ua: device.userAgent,
      p_ip: device.ip,
    });
    if (error || !data) return null;
    const outcome = (data as { outcome?: string }).outcome;
    if (
      outcome === 'same' || outcome === 'registered' || outcome === 'replaced' ||
      outcome === 'takeover' || outcome === 'conflict-logged' || outcome === 'refused' ||
      outcome === 'revoked'
    ) {
      return outcome;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * The answer for one session, remembered for a minute.
 *
 * Every authenticated request goes through the check, and the app makes many of
 * them: one database round-trip per request would be a tax on every page. A
 * session's standing cannot change faster than this without a request having
 * passed, so a minute is enough — and it is also the activity stamp's granularity.
 */
const sessionCheckCache = new Map<string, { outcome: SessionOutcome | null; at: number }>();
const CHECK_TTL_MS = 60_000;

/** Forget a session's cached answer (tests; and when a session is ended). */
export function forgetSessionCheck(sessionId: string): void {
  sessionCheckCache.delete(sessionId);
}

/**
 * The check every authenticated request goes through.
 *
 * Returns 'refuse' only when the policy enforces and the database says another
 * device holds the account. In 'log' mode it returns 'allow-and-log' instead, and
 * the caller writes the line it would have refused on.
 */
export async function checkRequestSession(
  request: NextRequest,
  userId: string,
): Promise<{ verdict: SessionVerdict; outcome: SessionOutcome | null; mode: SessionMode }> {
  const policy = await getSessionPolicy();
  if (policy.enforcement === 'off') return { verdict: 'allow', outcome: null, mode: 'off' };

  const claims = readTokenClaims(readAccessToken(request));
  // A token without a session id (older tokens, a hand-built request): no opinion.
  if (!claims.sessionId) return { verdict: 'allow', outcome: null, mode: policy.enforcement };

  const hit = sessionCheckCache.get(claims.sessionId);
  if (hit && Date.now() - hit.at < CHECK_TTL_MS) {
    return { verdict: sessionVerdict(policy.enforcement, hit.outcome), outcome: hit.outcome, mode: policy.enforcement };
  }

  const outcome = await registerRequestSession(request, userId);
  if (sessionCheckCache.size > 5000) sessionCheckCache.clear();
  sessionCheckCache.set(claims.sessionId, { outcome, at: Date.now() });
  return { verdict: sessionVerdict(policy.enforcement, outcome), outcome, mode: policy.enforcement };
}

/** End the session behind this request (sign-out). */
export async function endRequestSession(
  request: NextRequest,
  userId: string,
  reason: 'signout' | 'revoked-by-user' = 'signout',
): Promise<boolean> {
  try {
    const claims = readTokenClaims(readAccessToken(request));
    if (!claims.sessionId) return false;
    const { data, error } = await supabaseServer.rpc('session_end', {
      p_user: userId,
      p_session: claims.sessionId,
      p_reason: reason,
    });
    forgetSessionCheck(claims.sessionId);
    return !error && data === true;
  } catch {
    return false;
  }
}

/** End every other session of this account, keeping the one asking. */
export async function revokeOtherSessions(request: NextRequest, userId: string): Promise<number> {
  try {
    const claims = readTokenClaims(readAccessToken(request));
    const { data, error } = await supabaseServer.rpc('session_revoke_others', {
      p_user: userId,
      p_keep_session: claims.sessionId,
      p_reason: 'revoked-by-user',
    });
    if (error) return 0;
    return Number(data ?? 0);
  } catch {
    return 0;
  }
}
