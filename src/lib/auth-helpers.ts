// =====================================================
// Shared Authentication & Authorization Helpers
// =====================================================
// This module provides reusable auth utilities for all API routes.
// It consolidates the 3+ different auth patterns that were previously
// duplicated across routes into a single, consistent, and secure approach.

import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import type { UserRole } from '@/lib/types';
import { checkAdminMfa, checkSecondFactor } from '@/lib/mfa-server';
import { rememberVerifiedActor } from '@/lib/audit-context';
import { shouldBlockPendingVerification } from '@/lib/pending-verification-guard';
import { CAPABILITY_KEYS } from '@/lib/permissions/capabilities';
import { readAdminCapabilities } from '@/lib/permissions/admin-capabilities';
import { checkRequestSession, recordSessionRefusal } from '@/lib/session-registry';
import { SESSION_CONFLICT_MESSAGE, readAccessToken, readTokenClaims } from '@/lib/session-identity';

// ─── Types ───

export interface AuthResult {
  success: true;
  user: {
    id: string;
    email?: string;
    app_metadata?: Record<string, unknown>;
    // Supabase's own user metadata, passed through as-is for the routes that read
    // the name and avatar out of it.
    user_metadata?: Record<string, unknown>;
  };
}

export interface AuthError {
  success: false;
  error: string;
  status: number;
}

export type AuthResponse = AuthResult | AuthError;

// ─── Core Auth Functions ───


const SECOND_FACTOR_EXEMPT_PATHS = ['/api/auth/2fa/status', '/api/auth/2fa/send', '/api/auth/2fa/verify', '/api/auth/2fa/otp-login', '/api/audit/login'];
const BAN_EXEMPT_PATHS = ['/api/auth/me', '/api/check-ban', '/api/auth/logout', '/api/auth/signout'];
function requestPathname(request: NextRequest): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return '';
  }
}
function isSecondFactorExemptPath(request: NextRequest): boolean {
  const p = requestPathname(request);
  return SECOND_FACTOR_EXEMPT_PATHS.includes(p) || isBanExemptPath(request);
}

/**
 * Endpoints that stay reachable for a revoked session: the client must be able to clear
 * itself. Everything else, /api/auth/me included, is refused so the app knows it was
 * signed out from another device.
 */
function isSignOutPath(request: NextRequest): boolean {
  const p = requestPathname(request);
  return p === '/api/auth/logout' || p.startsWith('/api/auth/logout/')
    || p === '/api/auth/signout' || p.startsWith('/api/auth/signout/')
    // A refused session must still be able to end itself (v272), or the account
    // stays occupied by a device that has already been turned away.
    || p === '/api/auth/session/end' || p.startsWith('/api/auth/session/end/');
}

/**
 * The devices screen's own routes. A session that was refused has to be able to open
 * it and end the session that is holding the account, so these stay reachable.
 */
function isSessionExemptPath(request: NextRequest): boolean {
  const p = requestPathname(request);
  return p === '/api/auth/sessions' || p.startsWith('/api/auth/sessions/');
}

function isBanExemptPath(request: NextRequest): boolean {
  const p = requestPathname(request);
  return BAN_EXEMPT_PATHS.some((x) => p === x || p.startsWith(x + '/'));
}

// Short cache so a ban or unban takes effect within ~20 seconds without a query per request.
const banCache = new Map<string, { banned: boolean; at: number }>();
async function isEmailBanned(email: string): Promise<boolean> {
  const key = email.toLowerCase();
  const hit = banCache.get(key);
  if (hit && Date.now() - hit.at < 20_000) return hit.banned;
  let banned = false;
  try {
    const { data } = await supabaseServer
      .from('banned_users')
      .select('is_active, ban_until')
      .eq('email', email)
      .maybeSingle();
    if (data) {
      const active = data.is_active === undefined || data.is_active === null || data.is_active === true;
      const expired = data.ban_until ? new Date(data.ban_until as string) <= new Date() : false;
      banned = active && !expired;
    }
  } catch {
    banned = false; // fail open: a database hiccup must not lock everyone out
  }
  if (banCache.size > 5000) banCache.clear();
  banCache.set(key, { banned, at: Date.now() });
  return banned;
}

/**
 * Authenticate a request by verifying the user's identity.
 * Checks Bearer token first, then falls back to cookie-based auth.
 * 
 * This should be the SINGLE auth pattern used across all API routes.
 */
export async function authenticateRequest(request: NextRequest): Promise<AuthResponse> {
  let authUser: AuthResult['user'] | null = null;

  // Strategy 1: Bearer token in Authorization header
  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    try {
      const { data: { user }, error } = await supabaseServer.auth.getUser(token);
      if (!error && user) {
        authUser = user;
      }
    } catch {
      // Token verification failed, try cookie auth
    }
  }

  // Strategy 2: Cookie-based auth (from middleware or direct session)
  if (!authUser) {
    try {
      const serverClient = await getSupabaseServerClient();
      const { data: { user }, error } = await serverClient.auth.getUser();
      if (!error && user) {
        authUser = user;
      }
    } catch {
      // Cookie auth failed
    }
  }

  // NOTE: Strategy 3 (x-user-id header trust) was REMOVED for security.
  // A client could set the x-user-id header to any user's ID and impersonate them.
  // There was no HMAC or signature to prove the header was set by trusted middleware.
  // If middleware-based auth is needed in the future, it must use signed tokens.

  if (!authUser) {
    return {
      success: false,
      error: 'يرجى تسجيل الدخول أولاً',
      status: 401,
    };
  }

  // A banned account is locked out of every API (the app also shows the ban screen).
  // Only the endpoints that report the ban status stay reachable.
  if (authUser.email && !isBanExemptPath(request)) {
    if (await isEmailBanned(authUser.email)) {
      return {
        success: false,
        error: 'تم حظر حسابك من استخدام المنصة',
        status: 403,
      };
    }
  }

  // v219: unverified (pending_verification) students are limited to the auth
  // endpoints until they verify their phone over Telegram. This is the global
  // net behind requireEligibleStudent, which only protects the routes that
  // remember to call it.
  {
    const { role, status, revokedAt } = await fetchRoleAndStatus(authUser.id);

    // An administrator can sign this account out of every device. Any token issued before
    // that moment is refused here, so every open session dies on its next request, not just
    // the one in the browser that was used. Sign-out itself stays reachable.
    if (revokedAt && !isSignOutPath(request)) {
      const issuedAt = tokenIssuedAtSeconds(request);
      if (issuedAt !== null && issuedAt * 1000 < new Date(revokedAt).getTime()) {
        return {
          success: false,
          error: 'تم تسجيل الخروج من جميع الأجهزة. سجّل الدخول من جديد.',
          status: 401,
        };
      }
    }

    if (shouldBlockPendingVerification(role, status, requestPathname(request))) {
      return {
        success: false,
        error: 'يجب تأكيد رقم هاتفك أولاً عبر تليجرام.',
        status: 403,
      };
    }
  }

  // One session per account (v272). The access token names its own session, so the
  // server can tell whether this request comes from the session the account is
  // currently open on.
  //
  // The policy starts at 'log': a second device is recorded and the line that would
  // have refused it is written, but nobody is refused. Sign-out stays reachable so a
  // refused device can always clear itself. Any failure inside the check is "no
  // opinion" — a session check must never be the reason someone cannot sign in.
  if (!isSignOutPath(request) && !isSessionExemptPath(request)) {
    const session = await checkRequestSession(request, authUser.id);
    if (session.verdict === 'refuse') {
      // Written where an admin can see it: who was turned away, from which device,
      // and why. The client shows the same message with a way out of it.
      await recordSessionRefusal(request, authUser.id, session.outcome, session.mode);
      return {
        success: false,
        error: SESSION_CONFLICT_MESSAGE,
        status: 401,
      };
    }
    if (session.verdict === 'allow-and-log') {
      // Log mode: nobody is refused, so the row is how this conflict becomes visible
      // before enforcement is turned on.
      await recordSessionRefusal(request, authUser.id, session.outcome, session.mode);
      console.warn(
        `[session] would refuse: user=${authUser.id} mode=${session.mode} outcome=${session.outcome}`,
      );
    }
  }

  // Any user who turned on a second factor (authenticator code or Telegram code): no API works until this
  // session passed it. Users without one are untouched. The challenge endpoints and sign-out stay reachable.
  if (!isSecondFactorExemptPath(request)) {
    const mfa = await checkSecondFactor(request, authUser.id);
    if (mfa) return { success: false, error: mfa.error, status: mfa.status };
  }

  // Audit log: from here on database writes for this request carry the verified actor.
  rememberVerifiedActor(request, { id: authUser.id, email: authUser.email });

  return {
    success: true,
    user: authUser,
  };
}

/**
 * Get the user's role from the database (source of truth).
 * Does NOT trust user_metadata or app_metadata from JWT claims alone,
 * as those can be stale or (for user_metadata) user-modifiable.
 */
export async function getUserRole(userId: string): Promise<UserRole | null> {
  try {
    const { data: profile, error } = await supabaseServer
      .from('users')
      .select('role')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      // A failed read is not "this user has no role": say so loudly, because the caller falls
      // back to the token's own claim and we need to know the database was the weak link.
      console.error('[Auth] getUserRole DB error:', error.message, 'user=', userId);
      return null;
    }
    return (profile?.role as UserRole) || null;
  } catch (err) {
    console.error('[Auth] getUserRole exception:', err);
    return null;
  }
}

/**
 * Authenticate + verify the user is an admin or superadmin.
 * Checks the database for the role first, then falls back to app_metadata
 * for the superadmin case (handles CHECK constraint issue).
 */
export async function requireAdmin(request: NextRequest): Promise<AuthResponse & { role?: UserRole }> {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authResult;

  const role = await getUserRole(authResult.user.id);
  if (role === 'admin' || role === 'superadmin') {
    const mfa = await checkAdminMfa(request, authResult.user.id);
    if (mfa) return mfa;
    return { ...authResult, role };
  }

  // Check app_metadata for superadmin fallback (handles CHECK constraint issue)
  const appRole = authResult.user.app_metadata?.role as UserRole | undefined;
  if (appRole === 'superadmin') {
    const mfa = await checkAdminMfa(request, authResult.user.id);
    if (mfa) return mfa;
    return { ...authResult, role: 'superadmin' };
  }

  return {
    success: false,
    error: 'غير مصرح بالوصول',
    status: 403,
  };
}

/**
 * The capabilities granted to one user, as stored in supervisor_capabilities.
 *
 * An admin has rows there once the superadmin narrows what they may do; a superadmin holds every
 * capability by role and never needs a lookup.
 */
export async function getUserCapabilities(userId: string): Promise<string[]> {
  try {
    const { data, error } = await supabaseServer
      .from('supervisor_capabilities')
      .select('capability')
      .eq('user_id', userId);
    if (error) {
      console.error('[Auth] getUserCapabilities DB error:', error.message);
      return [];
    }
    return ((data ?? []) as { capability: string }[]).map((r) => r.capability);
  } catch (err) {
    console.error('[Auth] getUserCapabilities exception:', err);
    return [];
  }
}

/**
 * Authenticate + verify the caller may perform one named capability.
 *
 * superadmin: everything. admin: everything until the superadmin narrows it.
 * written in supervisor_capabilities for that person — no row means 403. Anyone else: 403.
 *
 * This is the server-side half of the capability model. Hiding a button is a courtesy;
 * this is what actually stops an admin whose set does not include the capability.
 */
/**
 * The role a request is judged by.
 *
 * The database is the source of truth. If that read fails (a null role), the token's own
 * app_metadata.role is used instead, the same fallback the superadmin path has always had, so a
 * transient read failure cannot lock an admin out of screens they were granted. Capability grants
 * are still read from the database, so this never widens what anyone may do.
 */
export function resolveEffectiveRole(dbRole: UserRole | null, appRole: unknown): UserRole | null {
  if (dbRole) return dbRole;
  const claimed = typeof appRole === 'string' ? appRole : null;
  if (claimed === 'superadmin' || claimed === 'admin') return claimed;
  return null;
}

export async function requireCapability(
  request: NextRequest,
  capability: string,
): Promise<AuthResponse & { role?: UserRole; capabilities?: string[] }> {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authResult;

  const dbRole = await getUserRole(authResult.user.id);
  const appRole = authResult.user.app_metadata?.role;
  const role = resolveEffectiveRole(dbRole, appRole);
  if (!dbRole && role) {
    console.warn('[Auth] role read failed; using the token claim', { user: authResult.user.id, role });
  }

  if (role === 'superadmin' || (role !== 'admin' && appRole === 'superadmin')) {
    const mfa = await checkAdminMfa(request, authResult.user.id);
    if (mfa) return mfa;
    return { ...authResult, role: 'superadmin' };
  }

  if (role === 'admin') {
    const mfa = await checkAdminMfa(request, authResult.user.id);
    if (mfa) return mfa;
    // An admin is a supervisor. The superadmin narrows what one may do by granting capabilities;
    // an admin with no rows at all keeps every capability, which is the default the user chose.
    const held = await readAdminCapabilities(authResult.user.id);
    if (held.failed) {
      return { success: false, error: 'تعذّر التحقق من الصلاحيات', status: 403 };
    }
    if (held.full_access) return { ...authResult, role, capabilities: CAPABILITY_KEYS };
    if (held.capabilities.includes(capability)) {
      return { ...authResult, role, capabilities: held.capabilities };
    }
    return {
      success: false,
      error: 'غير مصرح بهذه الصلاحية',
      status: 403,
    };
  }

  return { success: false, error: 'غير مصرح بالوصول', status: 403 };
}

/**
 * Authenticate + verify the user is a superadmin only.
 * Checks the DB role first (primary source of truth).
 * If DB says not superadmin, also checks app_metadata.role as a fallback.
 * This handles the case where the DB CHECK constraint blocks 'superadmin'
 * but app_metadata has been set correctly via the admin API.
 */
export async function requireSuperAdmin(request: NextRequest): Promise<AuthResponse & { role?: UserRole }> {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authResult;

  const role = await getUserRole(authResult.user.id);

  if (role === 'superadmin') {
    const mfa = await checkAdminMfa(request, authResult.user.id);
    if (mfa) return mfa;
    return { ...authResult, role };
  }

  // DB role is not 'superadmin' — check app_metadata as fallback.
  // This handles the case where the CHECK constraint prevents storing 'superadmin'
  // in the DB but app_metadata was set correctly via supabaseServer.auth.admin.updateUserById().
  const appRole = authResult.user.app_metadata?.role as UserRole | undefined;
  if (appRole === 'superadmin') {
    console.warn(`[Auth] requireSuperAdmin: DB role='${role}' but app_metadata.role='superadmin' — allowing via app_metadata`);
    const mfa2 = await checkAdminMfa(request, authResult.user.id);
    if (mfa2) return mfa2;
    return { ...authResult, role: 'superadmin' };
  }

  return {
    success: false,
    error: 'هذا الإجراء يتطلب صلاحيات مدير المنصة فقط',
    status: 403,
  };
}

/**
 * Authenticate + verify the user is a teacher (or admin/superadmin).
 */
export async function requireTeacher(request: NextRequest): Promise<AuthResponse & { role?: UserRole }> {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authResult;

  const role = await getUserRole(authResult.user.id);
  console.log('[Auth] requireTeacher check:', { userId: authResult.user.id, role, hasRole: !!role });
  if (!role || (role !== 'teacher' && role !== 'admin' && role !== 'superadmin')) {
    return {
      success: false,
      error: 'هذا الإجراء متاح للمدرسين فقط',
      status: 403,
    };
  }

  return { ...authResult, role };
}

/**
 * Authenticate + verify the user is a registration_agent (and ONLY that).
 * Admins/teachers cannot use agent endpoints (their flows are separate).
 *
 * As of v65: the agent row carries its own `teacher_id` directly
 * (no source indirection). `source_id` may be NULL for new agents.
 */
export async function requireAgent(
  request: NextRequest
): Promise<
  | (AuthResult & {
      role: 'registration_agent';
      agent: {
        id: string;
        source_id: string | null;
        teacher_id: string;
        allowed_sections: string[] | null; // v114: null = all teacher sections allowed
      };
      sourceTeacherId: string; // kept for backward compat with existing routes
    })
  | AuthError
> {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authResult;

  const role = await getUserRole(authResult.user.id);
  if (role !== 'registration_agent') {
    return {
      success: false,
      error: 'هذا الإجراء متاح للوكلاء فقط',
      status: 403,
    };
  }

  // Fetch the agent's row + teacher_id directly (v65 path).
  // Falls back to source.teacher_id for old agents that haven't been
  // backfilled yet.
  const { data: agentRow, error } = await supabaseServer
    .from('registration_agents')
    .select(
      'id, source_id, teacher_id, allowed_sections, ' +
        'source:registration_sources(teacher_id)'
    )
    .eq('user_id', authResult.user.id)
    .eq('is_active', true)
    .single();

  if (error || !agentRow) {
    return {
      success: false,
      error: 'لم يتم العثور على وكيل نشط مرتبط بحسابك',
      status: 403,
    };
  }

  const row = agentRow as unknown as {
    id: string;
    source_id: string | null;
    teacher_id: string | null;
    allowed_sections: string[] | null;
    source: { teacher_id: string } | null;
  };

  const directTeacherId = row.teacher_id;
  const sourceTeacherId =
    directTeacherId ?? row.source?.teacher_id ?? null;

  if (!sourceTeacherId) {
    return {
      success: false,
      error: 'تعذر الوصول إلى بيانات المدرس المرتبط بحسابك',
      status: 403,
    };
  }

  return {
    ...authResult,
    role: 'registration_agent',
    agent: {
      id: row.id,
      source_id: row.source_id,
      teacher_id: sourceTeacherId,
      allowed_sections: row.allowed_sections,
    },
    sourceTeacherId,
  };
}

/**
 * Authenticate + verify the user is a student (role='student').
 * Does NOT enforce account_status — that's left to the caller.
 */
export async function requireStudent(
  request: NextRequest
): Promise<AuthResponse & { role?: 'student' }> {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authResult;

  const role = await getUserRole(authResult.user.id);
  if (role !== 'student') {
    return {
      success: false,
      error: 'هذا الإجراء متاح للطلاب فقط',
      status: 403,
    };
  }
  // Cast to satisfy TS — at this point we know authResult is AuthResult and role is 'student'.
  return { ...authResult, role: 'student' } as AuthResponse & { role: 'student' };
}

/**
 * Helper used by both requireActiveStudent and requirePendingStudent.
 * Fetches the student's account_status from the DB (server-side source of truth).
 */
async function fetchAccountStatus(userId: string): Promise<'pending_verification' | 'pending' | 'active' | 'suspended' | null> {
  try {
    const { data, error } = await supabaseServer
      .from('users')
      .select('account_status')
      .eq('id', userId)
      .maybeSingle();
    if (error) {
      console.error('[Auth] fetchAccountStatus DB error:', error.message);
      return null;
    }
    return (data as { account_status?: string } | null)?.account_status as
      | 'pending'
      | 'active'
      | 'suspended'
      | null;
  } catch (err) {
    console.error('[Auth] fetchAccountStatus exception:', err);
    return null;
  }
}

import { roleStatusCache, type RoleStatusRow } from '@/lib/auth-session-cache';
async function fetchRoleAndStatus(userId: string): Promise<RoleStatusRow> {
  const hit = roleStatusCache.get(userId);
  if (hit && Date.now() - hit.at < 10_000) return { role: hit.role, status: hit.status, revokedAt: hit.revokedAt };
  try {
    const { data, error } = await supabaseServer
      .from('users')
      .select('role, account_status, sessions_revoked_at')
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) {
      if (error) console.error('[Auth] fetchRoleAndStatus DB error:', error.message);
      return { role: null, status: null, revokedAt: null };
    }
    const row = data as { role?: string | null; account_status?: string | null; sessions_revoked_at?: string | null };
    const out = { role: row.role ?? null, status: row.account_status ?? null, revokedAt: row.sessions_revoked_at ?? null };
    if (roleStatusCache.size > 5000) roleStatusCache.clear();
    roleStatusCache.set(userId, { ...out, at: Date.now() });
    return out;
  } catch (err) {
    console.error('[Auth] fetchRoleAndStatus exception:', err);
    return { role: null, status: null, revokedAt: null };
  }
}

/**
 * True when an administrator revoked this account's sessions after the token behind this
 * request was issued. Routes that do their own authentication (/api/auth/me) call this so a
 * revoked session is refused there too.
 */
export async function isSessionRevoked(request: NextRequest, userId: string): Promise<boolean> {
  const { revokedAt } = await fetchRoleAndStatus(userId);
  if (!revokedAt) return false;
  const issuedAt = tokenIssuedAtSeconds(request);
  return issuedAt !== null && issuedAt * 1000 < new Date(revokedAt).getTime();
}

/**
 * The moment the access token behind this request was issued (unix seconds), read from the
 * JWT payload. Returns null when no token can be read, in which case the revocation check is
 * skipped rather than guessing.
 */
function tokenIssuedAtSeconds(request: NextRequest): number | null {
  // The same reader the session check uses (Authorization header, then the
  // Supabase session cookie), so both read the identical token.
  return readTokenClaims(readAccessToken(request)).issuedAt;
}


/**
 * Authenticate + verify the user is a student with account_status='active'.
 * Use this guard on any student API route that gives access to course
 * content, quizzes, files, etc.
 *
 * PENDING students get a 403 (they must complete the activation flow first).
 * SUSPENDED students also get a 403 (admin must manually re-activate).
 */
export async function requireActiveStudent(
  request: NextRequest
): Promise<AuthResponse & { role: 'student' }> {
  const auth = await requireStudent(request);
  if (!auth.success) return auth as AuthResponse & { role: 'student' };

  const accountStatus = await fetchAccountStatus(auth.user.id);
  if (accountStatus !== 'active') {
    return {
      success: false,
      error:
        accountStatus === 'pending'
          ? 'يجب تفعيل حسابك أولاً عبر إكمال دورة الدفع قبل الوصول إلى المحتوى'
          : 'حسابك موقوف. تواصل مع الإدارة.',
      status: 403,
    } as unknown as AuthResponse & { role: 'student' };
  }
  return auth as AuthResponse & { role: 'student' };
}

/**
 * Authenticate + verify the user is a student with account_status='pending'.
 * Use this guard on activation-flow endpoints (link-teacher, create-order,
 * list-available-courses) so ACTIVE students can't re-enter the activation flow.
 */
export async function requirePendingStudent(
  request: NextRequest
): Promise<AuthResponse & { role: 'student' }> {
  const auth = await requireStudent(request);
  if (!auth.success) return auth as AuthResponse & { role: 'student' };

  const accountStatus = await fetchAccountStatus(auth.user.id);
  if (accountStatus !== 'pending') {
    return {
      success: false,
      error:
        accountStatus === 'active'
          ? 'حسابك مفعّل بالفعل. انتقل إلى لوحتك الرئيسية.'
          : 'حسابك موقوف. تواصل مع الإدارة.',
      status: 403,
    } as unknown as AuthResponse & { role: 'student' };
  }
  return auth as AuthResponse & { role: 'student' };
}

/**
 * Authenticate + verify the user is a student with account_status
 * 'pending' OR 'active' (i.e. NOT suspended). Used by endpoints that
 * both PENDING and ACTIVE students need (e.g., create-order, view
 * available courses). SUSPENDED students get 403.
 */
export async function requireEligibleStudent(
  request: NextRequest
): Promise<AuthResponse & { role: 'student' }> {
  const auth = await authenticateRequest(request);
  if (!auth.success) return auth as AuthResponse & { role: 'student' };

  // One query for role + account status (was two), kept ~10s per instance so a burst of
  // student requests does not hit the users table once per call. A suspension or role change
  // therefore takes effect within ~10 seconds.
  const profile = await fetchRoleAndStatus(auth.user.id);
  if (profile.role !== 'student') {
    return {
      success: false,
      error: 'هذا الإجراء متاح للطلاب فقط',
      status: 403,
    } as unknown as AuthResponse & { role: 'student' };
  }
  const accountStatus = profile.status;
  if (accountStatus === 'suspended') {
    return {
      success: false,
      error: 'حسابك موقوف. تواصل مع الإدارة.',
      status: 403,
    } as unknown as AuthResponse & { role: 'student' };
  }
  // v73: pending_verification students must verify their phone first.
  if (accountStatus === 'pending_verification') {
    return {
      success: false,
      error: 'يجب تأكيد رقم هاتفك أولاً عبر تليجرام.',
      status: 403,
    } as unknown as AuthResponse & { role: 'student' };
  }
  // 'pending' and 'active' are both allowed.
  return auth as AuthResponse & { role: 'student' };
}

/**
 * Create a standardized auth error response.
 */
export function authErrorResponse(authResult: AuthError): NextResponse {
  return NextResponse.json(
    { success: false, error: authResult.error },
    { status: authResult.status }
  );
}

/**
 * Verify that the authenticated user matches the requested userId.
 * Prevents users from performing actions on behalf of other users.
 */
export function verifyOwnership(authUserId: string, requestedUserId: string): AuthError | null {
  if (authUserId !== requestedUserId) {
    return {
      success: false,
      error: 'غير مصرح بتعديل بيانات مستخدم آخر',
      status: 403,
    };
  }
  return null;
}

