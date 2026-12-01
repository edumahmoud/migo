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

async function hasVerifiedTotp(userId: string): Promise<boolean> {
  const hit = factorCache.get(userId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.has;
  try {
    const { data, error } = await supabaseServer.auth.admin.mfa.listFactors({ userId });
    if (error) return false; // fail open only on lookup error: never lock admins out by a read failure
    const has = (data?.factors ?? []).some((f) => f.factor_type === 'totp' && f.status === 'verified');
    factorCache.set(userId, { has, at: Date.now() });
    return has;
  } catch {
    return false;
  }
}

/** Returns an error response body when MFA is required but the session is aal1, else null. */
export async function checkAdminMfa(
  request: NextRequest,
  userId: string,
): Promise<{ success: false; error: string; status: number } | null> {
  if (!(await hasVerifiedTotp(userId))) return null;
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
  return { success: false, error: 'يلزم تأكيد كود المصادقة (MFA) أولاً', status: 401 };
}
