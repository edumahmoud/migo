import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * POST /api/auth/check-first-user
 *
 * v340: this endpoint reports a role. It never grants one.
 *
 * It used to promote the caller to superadmin whenever no superadmin row existed,
 * which made a login a way to mint a platform owner. Promotion now happens only
 * through POST /api/admin/bootstrap-superadmin, which needs a server secret and
 * refuses once any superadmin exists.
 *
 * The endpoint stays because the client calls it after sign-in to learn its role.
 * It returns the role stored on the profile and nothing else.
 */
export async function POST(request: NextRequest) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 60 * 60_000, scope: 'auth-check-first-user' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  try {
    // ─── Authentication check ───
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json(
        { success: false, error: 'غير مصرح — يرجى تسجيل الدخول' },
        { status: 401 }
      );
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: { user: authUser }, error: authError } = await supabaseServer.auth.getUser(token);

    if (authError || !authUser) {
      return NextResponse.json(
        { success: false, error: 'جلسة غير صالحة — يرجى تسجيل الدخول مرة أخرى' },
        { status: 401 }
      );
    }

    // Parse body safely
    let body: { userId?: string };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'طلب غير صالح' },
        { status: 400 }
      );
    }

    const { userId } = body;
    if (!userId) {
      return NextResponse.json(
        { success: false, error: 'معرف المستخدم مطلوب' },
        { status: 400 }
      );
    }

    // ─── Verify the authenticated user matches the userId being promoted ───
    if (authUser.id !== userId) {
      return NextResponse.json(
        { success: false, error: 'غير مصرح — لا يمكنك ترقية مستخدم آخر' },
        { status: 403 }
      );
    }

    // ─── Check if user already has a profile ───
    const { data: currentProfile } = await supabaseServer
      .from('users')
      .select('*')
      .eq('id', userId)
      .single();

    // ─── If profile exists and is already superadmin → done ───
    if (currentProfile?.role === 'superadmin') {
      // v340: no app_metadata write from a login path either. The DB role is the
      // authority; the bootstrap endpoint keeps the metadata mirror in step.
      return NextResponse.json({
        success: true,
        promoted: false,
        role: 'superadmin',
        user: currentProfile,
      });
    }

    // ─── CORE LOGIC: Check if ANY superadmin exists in the system ───
    // This is the ONLY reliable way to determine if this is the first user.
    // We intentionally ignore system_initialized because it can have stale data.
    const { count: superadminCount, error: countError } = await supabaseServer
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'superadmin');

    if (countError) {
      console.error('[check-first-user] Error counting superadmins:', countError);
      // Don't fail — try to proceed with the user count fallback
    }

    const superadminExists = (superadminCount ?? 0) > 0;

    // Also check: does the user's app_metadata already say superadmin?
    // (from a previous promotion that couldn't update the DB)
    const appRoleIsSuperadmin = authUser.app_metadata?.role === 'superadmin';

    if (superadminExists && !appRoleIsSuperadmin) {
      // A superadmin already exists and this user is NOT it → return their current role
      const returnedProfile = currentProfile || null;
      return NextResponse.json({
        success: true,
        promoted: false,
        role: returnedProfile?.role || null,
        user: returnedProfile,
      });
    }

    // ─── SECURITY (audit #2): bootstrap gate ───
    // Reaching here means NO superadmin exists and the caller is about to
    // be promoted. Previously ANY authenticated user could claim it — if
    // the superadmin account was ever deleted/demoted, the next caller
    // owned the platform. Restrict promotion to the earliest-created
    // account in the system (the platform owner who ran the original
    // setup). Anyone else gets their current role, no promotion.
    const { data: earliestUser } = await supabaseServer
      .from('users')
      .select('id')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (earliestUser && earliestUser.id !== userId) {
      console.warn('[check-first-user] REFUSED superadmin promotion — caller is not the earliest account', {
        caller: userId,
        earliest: earliestUser.id,
      });
      return NextResponse.json({
        success: true,
        promoted: false,
        role: currentProfile?.role || null,
        user: currentProfile || null,
      });
    }

    // ─── Extra gate: a populated platform never auto-promotes an ordinary account ───
    // Promotion without a superadmin is only for (a) a fresh install (this is the only account),
    // (b) an account that was already promoted via app_metadata, or (c) an existing admin.
    if (!appRoleIsSuperadmin && currentProfile?.role !== 'admin') {
      const { count: totalUsers } = await supabaseServer.from('users').select('id', { count: 'exact', head: true });
      if ((totalUsers ?? 0) > 1) {
        console.warn('[check-first-user] REFUSED superadmin promotion — platform already has users and caller is not an admin', { caller: userId });
        return NextResponse.json({
          success: true,
          promoted: false,
          role: currentProfile?.role || null,
          user: currentProfile || null,
        });
      }
    }

    // ─── v340: a login never grants a role ───
    // Everything above can only conclude "no superadmin exists". It no longer
    // promotes anyone: promotion is an explicit, secret-gated call to
    // /api/admin/bootstrap-superadmin, so a login path can never mint a platform
    // owner. The client still gets its current role and keeps working.
    console.warn('[check-first-user] REFUSED promotion — logins never grant roles; use /api/admin/bootstrap-superadmin', {
      caller: userId,
      superadminExists,
    });
    return NextResponse.json({
      success: true,
      promoted: false,
      role: currentProfile?.role || null,
      user: currentProfile || null,
    });
  } catch (error) {
    console.error('[check-first-user] Error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

/**
 * Try to update a user's role to 'superadmin' in the DB.
 * Returns the updated profile if successful, null if it fails
 * (e.g., CHECK constraint doesn't include 'superadmin').
 */

/**
 * Sync the user's role to Supabase auth app_metadata.
 * This ALWAYS works because it goes through the Auth admin API,
 * which bypasses DB-level CHECK constraints.
 */

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
