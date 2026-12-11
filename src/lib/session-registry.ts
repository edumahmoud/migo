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
import { claimRequestDevice, type DeviceOutcome } from '@/lib/device-accounts';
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
const sessionCheckCache = new Map<
  string,
  { outcome: SessionOutcome | null; device: DeviceOutcome | null; at: number }
>();
/**
 * How long a session's standing is remembered.
 *
 * In 'log' nothing is refused, so a minute is free. In 'enforce' the answer decides
 * whether someone gets in, and "sign out the other devices" should be felt promptly:
 * a shorter window bounds how long another instance can keep saying "allowed" after
 * a session was ended there. There is no shared cache to clear across instances, so
 * this window is the honest bound on how fast a revocation travels.
 */
const CHECK_TTL_MS = 60_000;
const CHECK_TTL_ENFORCE_MS = 15_000;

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

  const ttl = policy.enforcement === 'enforce' ? CHECK_TTL_ENFORCE_MS : CHECK_TTL_MS;
  const hit = sessionCheckCache.get(claims.sessionId);
  if (hit && Date.now() - hit.at < ttl) {
    return {
      verdict: combineVerdicts(sessionVerdict(policy.enforcement, hit.outcome), hit.device),
      outcome: hit.outcome,
      mode: policy.enforcement,
    };
  }

  const outcome = await registerRequestSession(request, userId);
  // The device behind the request: one account per device unless an admin marked it
  // shared. Same rule as the session check — it only refuses when the policy does.
  const device = await claimRequestDevice(request, userId);
  if (sessionCheckCache.size > 5000) sessionCheckCache.clear();
  sessionCheckCache.set(claims.sessionId, { outcome, device, at: Date.now() });
  return {
    verdict: combineVerdicts(sessionVerdict(policy.enforcement, outcome), device),
    outcome,
    mode: policy.enforcement,
  };
}

/**
 * The session verdict and the device verdict together. Either one can refuse; a
 * device that switched account while not enforcing is logged like a session conflict.
 */
function combineVerdicts(session: SessionVerdict, device: DeviceOutcome | null): SessionVerdict {
  if (session === 'refuse') return 'refuse';
  if (device === 'refused') return 'refuse';
  if (device === 'switch-logged') return 'allow-and-log';
  return session;
}

/**
 * A refused request, written where an admin can see it.
 *
 * The console line is for a developer; the audit row answers "why was my student
 * locked out at 9pm, and from which device". One row per session and outcome every ten
 * minutes: a client that keeps retrying must not fill the log. Never throws, and never
 * changes the decision — the caller has already made it.
 */
const refusalLoggedAt = new Map<string, number>();
const REFUSAL_LOG_TTL_MS = 10 * 60_000;

/** Forget the refusal throttle (tests, and after an admin clears a log). */
export function forgetRefusalLog(): void {
  refusalLoggedAt.clear();
}

export async function recordSessionRefusal(
  request: NextRequest,
  userId: string,
  outcome: SessionOutcome | null,
  mode: SessionMode,
): Promise<void> {
  try {
    const claims = readTokenClaims(readAccessToken(request));
    const refused = outcome === 'refused' || outcome === 'revoked';
    const key = `${claims.sessionId ?? 'no-session'}:${outcome ?? 'unknown'}`;
    const now = Date.now();
    const last = refusalLoggedAt.get(key);
    if (last && now - last < REFUSAL_LOG_TTL_MS) return;
    if (refusalLoggedAt.size > 5000) refusalLoggedAt.clear();
    refusalLoggedAt.set(key, now);

    const device = describeRequestDevice(request);
    const { error } = await supabaseServer.from('audit_events').insert({
      category: 'auth',
      action: refused ? 'auth.session_refused' : 'auth.session_conflict',
      outcome: refused ? 'denied' : 'success',
      severity: refused ? 'warning' : 'info',
      actor_id: userId,
      target_type: 'session',
      target_id: claims.sessionId ?? null,
      reason: outcome ?? 'unknown',
      metadata: { outcome: outcome ?? 'unknown', mode, device_id: device.deviceId, client: device.client },
      ip_address: device.ip,
      user_agent: device.userAgent,
      device_type: device.deviceType,
      os_name: device.os,
      browser_name: device.browser,
      device_id: device.deviceId,
      client_type: device.client,
      request_id: device.requestId,
      source: 'api',
    });
    if (error) console.warn('[session] refusal audit failed:', error.message);
  } catch (err) {
    console.warn('[session] refusal audit failed:', err instanceof Error ? err.message : err);
  }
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
    // This instance should not keep saying "allowed" for the sessions it just ended.
    sessionCheckCache.clear();
    return Number(data ?? 0);
  } catch {
    return 0;
  }
}

/** One row of the devices screen. */
export interface UserSessionRow {
  id: string;
  label: string | null;
  deviceId: string | null;
  userAgent: string | null;
  ip: string | null;
  lastActivity: string | null;
  createdAt: string | null;
  isActive: boolean;
  revokedAt: string | null;
  revokedReason: string | null;
  current: boolean;
}

/**
 * The account's sessions, newest activity first, with the one behind this request
 * marked. Only rows that carry a Supabase session id are listed: the rows written by
 * the retired client tracker cannot be matched to a request or ended from here.
 */
export async function listRequestSessions(request: NextRequest, userId: string): Promise<UserSessionRow[]> {
  try {
    const claims = readTokenClaims(readAccessToken(request));
    const { data, error } = await supabaseServer
      .from('user_sessions')
      .select('id, label, device_id, user_agent, ip_address, last_activity, created_at, is_active, revoked_at, revoked_reason, supabase_session_id')
      .eq('user_id', userId)
      .not('supabase_session_id', 'is', null)
      .order('last_activity', { ascending: false })
      .limit(50);
    if (error || !data) return [];
    return (data as Array<Record<string, unknown>>).map((row) => ({
      id: String(row.supabase_session_id ?? ''),
      label: (row.label as string | null) ?? null,
      deviceId: (row.device_id as string | null) ?? null,
      userAgent: (row.user_agent as string | null) ?? null,
      ip: (row.ip_address as string | null) ?? null,
      lastActivity: (row.last_activity as string | null) ?? null,
      createdAt: (row.created_at as string | null) ?? null,
      isActive: row.is_active === true && row.revoked_at == null,
      revokedAt: (row.revoked_at as string | null) ?? null,
      revokedReason: (row.revoked_reason as string | null) ?? null,
      current: !!claims.sessionId && row.supabase_session_id === claims.sessionId,
    }));
  } catch {
    return [];
  }
}

/** End one session of this account by its Supabase session id. */
export async function revokeSessionById(userId: string, sessionId: string): Promise<boolean> {
  try {
    const { data, error } = await supabaseServer.rpc('session_end', {
      p_user: userId,
      p_session: sessionId,
      p_reason: 'revoked-by-user',
    });
    forgetSessionCheck(sessionId);
    return !error && data === true;
  } catch {
    return false;
  }
}
