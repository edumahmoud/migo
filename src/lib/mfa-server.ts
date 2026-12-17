import type { NextRequest } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';

/**
 * Admin TOTP (Supabase native MFA). An admin/superadmin who has a VERIFIED
 * authenticator factor must present an aal2 session (the code was entered)
 * for admin APIs. Admins without a factor are unaffected (opt-in).
 */
const factorCache = new Map<string, { has: boolean; at: number }>();
const TTL_MS = 30_000;

function aalFromJwt(token: string): string | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const json = JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return typeof json.aal === 'string' ? json.aal : null;
  } catch {
    return null;
  }
}

export function invalidateMfaCache(userId: string) {
  factorCache.delete(userId);
}

type FactorState = 'enrolled' | 'none' | 'unknown';

/** One read of the factor list. null means the read itself failed. */
async function readVerifiedTotp(userId: string): Promise<boolean | null> {
  try {
    const { data, error } = await supabaseServer.auth.admin.mfa.listFactors({ userId });
    if (error) return null;
    return (data?.factors ?? []).some((f) => f.factor_type === 'totp' && f.status === 'verified');
  } catch {
    return null;
  }
}

/**
 * Whether this admin has a verified authenticator factor.
 *
 * 'unknown' is not the same as 'none': if the factor read fails we cannot tell
 * whether MFA applies, and answering 'none' would let an admin who did enrol sail
 * through on an aal1 session whenever that one read breaks. So the answer is
 * 'unknown', the caller refuses with a retryable error, and nothing is cached.
 */
async function hasVerifiedTotp(userId: string): Promise<FactorState> {
  const hit = factorCache.get(userId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.has ? 'enrolled' : 'none';

  let has = await readVerifiedTotp(userId);
  if (has === null) has = await readVerifiedTotp(userId); // one retry before refusing
  if (has === null) return 'unknown';

  // v340: only a POSITIVE answer is cached. Caching 'none' was the dangerous
  // direction: an admin who enrolled a factor a moment ago could still be read as
  // "no factor" for up to the TTL and sail through on an aal1 session. A negative
  // now costs one factor read per admin request, which is the cheap side of the
  // trade. The cache key is the user id, and the factor list is per user, so one
  // account's state can never be served for another.
  if (has) factorCache.set(userId, { has, at: Date.now() });
  return has ? 'enrolled' : 'none';
}

/** Returns an error response body when MFA is required but the session is aal1, else null. */
export async function checkAdminMfa(
  request: NextRequest,
  userId: string,
): Promise<{ success: false; error: string; status: number } | null> {
  const factorState = await hasVerifiedTotp(userId);
  if (factorState === 'none') return null;
  if (factorState === 'unknown') {
    // Admin surface only: refuse rather than let a failing read downgrade MFA, and
    // say it is retryable so an admin reads it as an outage, not a wrong code.
    return {
      success: false,
      error: 'تعذّر إكمال التحقق من المصادقة الآن. أعد المحاولة بعد لحظات.',
      status: 503,
    };
  }
  let aal: string | null = null;
  const header = request.headers.get('authorization');
  if (header?.startsWith('Bearer ')) {
    aal = aalFromJwt(header.substring(7));
  } else {
    try {
      const client = await getSupabaseServerClient();
      const { data } = await client.auth.getSession();
      if (data.session?.access_token) aal = aalFromJwt(data.session.access_token);
    } catch { /* treated as aal1 */ }
  }
  if (aal === 'aal2') return null;
  return { success: false, error: 'يلزم تأكيد رمز المصادقة (MFA) أولاً', status: 401 };
}

// ───────────────────────── Second factor for every role ─────────────────────────
// A user may turn on ONE of: authenticator app (Supabase TOTP, needs an aal2 session) or a Telegram
// code (needs the session id recorded in tg_2fa_sessions after the code was entered). Lookup errors fail open.

function claimsFromJwt(token: string): Record<string, unknown> | null {
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    return JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

export async function getRequestSessionId(request: NextRequest): Promise<string | null> {
  let token: string | null = null;
  const header = request.headers.get('authorization');
  if (header?.startsWith('Bearer ')) token = header.substring(7);
  else {
    try {
      const client = await getSupabaseServerClient();
      token = (await client.auth.getSession()).data.session?.access_token ?? null;
    } catch { /* none */ }
  }
  const c = token ? claimsFromJwt(token) : null;
  return c && typeof c.session_id === 'string' ? c.session_id : null;
}

const tgCache = new Map<string, { on: boolean; at: number }>();
export function invalidateTgCache(userId: string) { tgCache.delete(userId); }

export async function hasTelegramTwoFactor(userId: string, fresh = false): Promise<boolean> {
  const hit = tgCache.get(userId);
  if (!fresh && hit && Date.now() - hit.at < 15_000) return hit.on;
  try {
    const { data, error } = await supabaseServer.from('user_tg_2fa').select('user_id').eq('user_id', userId).maybeSingle();
    if (error) return false;
    const on = !!data;
    tgCache.set(userId, { on, at: Date.now() });
    return on;
  } catch {
    return false;
  }
}

export async function isTelegramSessionVerified(userId: string, sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false;
  try {
    const { data, error } = await supabaseServer.from('tg_2fa_sessions').select('session_id').eq('session_id', sessionId).eq('user_id', userId).maybeSingle();
    if (error) return true; // fail open on a read error
    return !!data;
  } catch {
    return true;
  }
}

/** Error body when the user turned on a second factor and this session has not passed it yet, else null. */
export async function checkSecondFactor(
  request: NextRequest,
  userId: string,
): Promise<{ success: false; error: string; status: number } | null> {
  const totp = await checkAdminMfa(request, userId);
  if (totp) {
    // Signed in with a Telegram code (non-admin): that session already passed its extra step.
    if (!(await isAdminUser(userId)) && (await sessionRowExists(userId, await getRequestSessionId(request)))) return null;
    return totp;
  }
  if (await hasTelegramTwoFactor(userId)) {
    const sid = await getRequestSessionId(request);
    if (!(await isTelegramSessionVerified(userId, sid))) {
      return { success: false, error: 'يلزم تأكيد رمز تليجرام أولاً', status: 401 };
    }
  }
  return null;
}

export async function isAdminUser(userId: string): Promise<boolean> {
  try {
    const { data } = await supabaseServer.from('users').select('role').eq('id', userId).maybeSingle();
    return data?.role === 'admin' || data?.role === 'superadmin';
  } catch {
    return true; // on error treat as admin: keeps the stricter check
  }
}

/** Strict (fails closed): used only where a row grants a bypass. */
export async function sessionRowExists(userId: string, sessionId: string | null): Promise<boolean> {
  if (!sessionId) return false;
  try {
    const { data, error } = await supabaseServer.from('tg_2fa_sessions').select('session_id').eq('session_id', sessionId).eq('user_id', userId).maybeSingle();
    return !error && !!data;
  } catch {
    return false;
  }
}
