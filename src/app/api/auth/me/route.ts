import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import { isSessionRevoked } from '@/lib/auth-helpers';

/**
 * Override the profile's role from app_metadata if the user is a superadmin.
 * This handles the case where the DB CHECK constraint prevents storing 'superadmin'
 * but the app_metadata has been set correctly via the admin API.
 * Also attempts to UPDATE the DB profile to 'superadmin' if the constraint has been fixed.
 */
async function applySuperadminOverride(
  profile: Record<string, unknown>,
  authUser: { id: string; app_metadata?: Record<string, unknown> }
): Promise<Record<string, unknown>> {
  const appRole = authUser.app_metadata?.role as string | undefined;

  if (appRole === 'superadmin' && profile.role !== 'superadmin') {
    // Try to UPDATE the DB profile to 'superadmin' (CHECK constraint might have been fixed)
    try {
      const { data: updatedProfile, error: updateError } = await supabaseServer
        .from('users')
        .update({ role: 'superadmin', updated_at: new Date().toISOString() })
        .eq('id', authUser.id)
        .select()
        .single();

      if (!updateError && updatedProfile) {
        console.log(`[auth/me] Promoted DB profile to superadmin for user ${authUser.id}`);
        return updatedProfile;
      }
    } catch {
      // UPDATE failed — fall through to override
    }

    // Can't update DB — override the role from app_metadata so the frontend sees 'superadmin'
    console.warn(`[auth/me] DB profile role is '${profile.role}' but app_metadata says 'superadmin' — overriding`);
    return { ...profile, role: 'superadmin' };
  }

  return profile;
}

/**
 * GET /api/auth/me
 * Fetches the current authenticated user's profile using the service role key.
 * This bypasses RLS policies that might block client-side queries.
 * Used by the auth store to reliably fetch user profiles during login/initialization.
 */
export async function GET(request: NextRequest) {
  try {
    // Try Bearer token first (from client-side auth header)
    let authUser = null;
    const authHeader = request.headers.get('authorization');
    if (authHeader?.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      const { data: { user }, error } = await supabaseServer.auth.getUser(token);
      if (!error && user) authUser = user;
    }

    // Fallback: try server-side cookie auth
    if (!authUser) {
      try {
        const serverClient = await getSupabaseServerClient();
        const { data: { user }, error } = await serverClient.auth.getUser();
        if (!error && user) authUser = user;
      } catch {
        // Cookie auth might fail in API routes
      }
    }

    if (!authUser) {
      return NextResponse.json({ error: 'غير مسجل الدخول' }, { status: 401 });
    }

    // An administrator can sign this account out of every device: a token issued before
    // that moment must not keep the app looking signed in.
    if (await isSessionRevoked(request, authUser.id)) {
      return NextResponse.json(
        { success: false, error: 'تم تسجيل الخروج من جميع الأجهزة. سجّل الدخول من جديد.', session_revoked: true },
        { status: 401 },
      );
    }

    // Fetch user profile using service role (bypasses RLS)
    const { data: profile, error: profileError } = await supabaseServer
      .from('users')
      .select('*')
      .eq('id', authUser.id)
      .single();

    if (profileError || !profile) {
      // Profile doesn't exist yet - the DB trigger (handle_new_user) should create it.
      // But sometimes there's a race condition or the trigger hasn't run yet.
      // In that case, we create it here.
      const userName = authUser.user_metadata?.full_name || authUser.user_metadata?.name || authUser.email?.split('@')[0] || 'مستخدم';
      const avatarUrl = authUser.user_metadata?.avatar_url || null;

      // Check if this is the first user by looking for any superadmin
      const { count: superadminCount } = await supabaseServer
        .from('users')
        .select('id', { count: 'exact', head: true })
        .eq('role', 'superadmin');

      // Also count total users as fallback
      const { count: totalUsers } = await supabaseServer
        .from('users')
        .select('id', { count: 'exact', head: true });

      const isFirstUser = (superadminCount ?? 0) === 0 && (totalUsers ?? 0) === 0;
      const defaultRole = isFirstUser ? 'superadmin' : 'student';

      // Check if app_metadata already says superadmin (from check-first-user)
      const appRoleIsSuperadmin = authUser.app_metadata?.role === 'superadmin';
      const effectiveRole = appRoleIsSuperadmin ? 'superadmin' : defaultRole;

      let { data: newProfile, error: insertError } = await supabaseServer
        .from('users')
        .insert({
          id: authUser.id,
          email: authUser.email || '',
          name: userName,
          role: effectiveRole,
          avatar_url: avatarUrl,
        })
        .select()
        .single();

      // If inserting with 'superadmin' fails (CHECK constraint), try 'admin' as fallback
      if (insertError && effectiveRole === 'superadmin') {
        const err = insertError as { code?: string; message?: string };
        const isCheckViolation = err.code === '23514' ||
          (err.message || '').includes('check constraint') ||
          (err.message || '').includes('violates');

        if (isCheckViolation) {
          console.warn('[auth/me] CHECK constraint blocks superadmin — inserting as admin, will override from app_metadata');
          const { data: adminProfile, error: adminInsertError } = await supabaseServer
            .from('users')
            .insert({
              id: authUser.id,
              email: authUser.email || '',
              name: userName,
              role: 'admin',
              avatar_url: avatarUrl,
            })
            .select()
            .single();

          if (!adminInsertError && adminProfile) {
            // Set app_metadata to 'superadmin' (always works)
            try {
              await supabaseServer.auth.admin.updateUserById(authUser.id, {
                app_metadata: { role: 'superadmin' },
              });
            } catch { /* non-critical */ }

            // Try to promote in DB (works if CHECK constraint was fixed by migration)
            const { data: promotedProfile } = await supabaseServer
              .from('users')
              .update({ role: 'superadmin', updated_at: new Date().toISOString() })
              .eq('id', authUser.id)
              .select()
              .single();

            if (promotedProfile) {
              newProfile = promotedProfile;
            } else {
              newProfile = { ...adminProfile, role: 'superadmin' };
            }

            return NextResponse.json({ profile: newProfile, isNew: true });
          }
        }
      }

      if (insertError) {
        // Might be a duplicate key error (race condition with trigger)
        const err = insertError as { code?: string; message?: string };
        if (err.code === '23505' || (err.message || '').includes('duplicate key')) {
          // Profile was created by the trigger — fetch it
          const { data: retryProfile } = await supabaseServer
            .from('users')
            .select('*')
            .eq('id', authUser.id)
            .single();

          if (retryProfile) {
            // CRITICAL: If app_metadata says superadmin, DO NOT downgrade it
            const existingAppRole = authUser.app_metadata?.role as string | undefined;
            if (existingAppRole === 'superadmin') {
              return NextResponse.json({ profile: { ...retryProfile, role: 'superadmin' }, isNew: true });
            }
            // Sync app_metadata from DB role
            if (retryProfile.role && existingAppRole !== retryProfile.role) {
              try {
                await supabaseServer.auth.admin.updateUserById(authUser.id, {
                  app_metadata: { role: retryProfile.role },
                });
              } catch { /* non-critical */ }
            }
            return NextResponse.json({ profile: retryProfile, isNew: true });
          }
        }
        return NextResponse.json({ error: 'فشل في إنشاء الملف الشخصي' }, { status: 500 });
      }

      // Sync app_metadata for the new profile
      if (effectiveRole === 'superadmin') {
        try {
          await supabaseServer.auth.admin.updateUserById(authUser.id, {
            app_metadata: { role: 'superadmin' },
          });
        } catch { /* non-critical */ }
      }

      return NextResponse.json({ profile: newProfile, isNew: true });
    }

    // Check ban status
    const { data: bannedRecord } = await supabaseServer
      .from('banned_users')
      .select('id, reason, banned_at, ban_until, is_active')
      .eq('email', profile.email)
      .maybeSingle();

    let banInfo = null;
    if (bannedRecord) {
      const isActive = bannedRecord.is_active === undefined || bannedRecord.is_active === true;
      const isExpired = bannedRecord.ban_until && new Date(bannedRecord.ban_until) <= new Date();

      if (isActive && !isExpired) {
        banInfo = {
          reason: bannedRecord.reason,
          bannedAt: bannedRecord.banned_at,
          banUntil: bannedRecord.ban_until,
          isPermanent: !bannedRecord.ban_until,
        };
      }
    }

    // Clean up corrupted avatar_url (if it contains institution logo path)
    if (profile.avatar_url && (
      profile.avatar_url.includes('/institution/logos/') ||
      profile.avatar_url.includes('/institution%2Flogos%2F')
    )) {
      // This avatar_url was corrupted by the old /api/avatar endpoint being used for institution logos
      // Clear it so the user sees their initials instead of the institution logo
      await supabaseServer
        .from('users')
        .update({ avatar_url: null })
        .eq('id', authUser.id);
      profile.avatar_url = null;
    }

    // ─── Superadmin override from app_metadata ───
    // If app_metadata says 'superadmin' but DB profile has a different role
    // (due to CHECK constraint blocking 'superadmin'), override the profile role.
    // This is the KEY mechanism: app_metadata is ALWAYS set correctly via
    // supabaseServer.auth.admin.updateUserById(), which bypasses DB constraints.
    const updatedProfile = await applySuperadminOverride(profile, authUser);

    // Sync role to auth app_metadata so middleware can check it without DB query.
    // This is critical for when RLS policies cause infinite recursion (42P17).
    // The middleware falls back to checking app_metadata.role.
    //
    // CRITICAL RULE: If app_metadata already says 'superadmin', NEVER overwrite it
    // with the DB profile's role. The DB might say 'student' or 'admin' because
    // the CHECK constraint blocks 'superadmin', but app_metadata is the source
    // of truth for superadmin status (set via admin API which bypasses constraints).
    const currentAppRole = authUser.app_metadata?.role as string | undefined;
    const effectiveRole = updatedProfile.role || profile.role;
    if (currentAppRole === 'superadmin') {
      // app_metadata already says superadmin — NEVER downgrade it.
      // The updatedProfile already has the override applied by applySuperadminOverride.
      // No need to sync — app_metadata is already correct.
    } else if (currentAppRole !== effectiveRole) {
      // Only sync if we're NOT downgrading from superadmin
      try {
        await supabaseServer.auth.admin.updateUserById(authUser.id, {
          app_metadata: { role: effectiveRole },
        });
      } catch {
        // Non-critical: if this fails, the middleware will still try the DB query
      }
    }

    // v68: sync account_status to app_metadata so middleware/auth guards
    // can read it without a DB query. Only sync if it has changed.
    const accountStatusFromDb = (updatedProfile as { account_status?: string }).account_status;
    const currentAppAccountStatus = authUser.app_metadata?.account_status as string | undefined;
    if (accountStatusFromDb && accountStatusFromDb !== currentAppAccountStatus) {
      // Don't overwrite superadmin role override that may be present.
      try {
        const existingAppMeta = authUser.app_metadata ?? {};
        await supabaseServer.auth.admin.updateUserById(authUser.id, {
          app_metadata: { ...existingAppMeta, account_status: accountStatusFromDb },
        });
      } catch {
        // non-critical
      }
    }

    return NextResponse.json({ profile: updatedProfile, banInfo });
  } catch (err) {
    console.error('[auth/me] Error:', err);
    return NextResponse.json({ error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
