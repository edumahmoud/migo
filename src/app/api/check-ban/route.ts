import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';

/**
 * GET /api/check-ban
 *
 * Checks if a user is banned. Requires authentication.
 * Users can only check their own ban status. Admins can check any user's status.
 */
export async function GET(request: NextRequest) {
  try {
    // ─── Authentication required ───
    const authResult = await authenticateRequest(request);
    if (!authResult.success) {
      return authErrorResponse(authResult);
    }
    const authenticatedUserId = authResult.user.id;

    const { searchParams } = new URL(request.url);
    const email = searchParams.get('email');
    const userId = searchParams.get('userId');

    if (!email && !userId) {
      return NextResponse.json(
        { success: false, error: 'البريد الإلكتروني أو معرف المستخدم مطلوب' },
        { status: 400 }
      );
    }

    // ─── Authorization: Users can only check their own ban status ───
    const userRole = await getUserRole(authenticatedUserId);
    const isAdmin = userRole === 'admin' || userRole === 'superadmin';

    // Non-admin users can only check their own ban status
    if (!isAdmin) {
      // Get user email for ownership check
      let authEmail: string | undefined;
      if (email) {
        const { data: profile } = await supabaseServer
          .from('users')
          .select('email')
          .eq('id', authenticatedUserId)
          .single();
        authEmail = profile?.email;
      }
      const isOwnCheck = (userId && userId === authenticatedUserId) ||
                         (email && email === authEmail);
      if (!isOwnCheck) {
        return NextResponse.json(
          { success: false, error: 'يمكنك التحقق من حالة الحظر الخاصة بك فقط' },
          { status: 403 }
        );
      }
    }

    // Try querying with new schema (has is_active column)
    let query = supabaseServer
      .from('banned_users')
      .select('*');

    if (email) {
      query = query.eq('email', email);
    } else if (userId) {
      query = query.eq('user_id', userId);
    }

    const { data: banRecords, error } = await query;

    if (error) {
      console.error('Error checking ban status:', error);
      return NextResponse.json(
        { success: false, error: 'حدث خطأ أثناء التحقق من حالة الحظر' },
        { status: 500 }
      );
    }

    if (!banRecords || banRecords.length === 0) {
      return NextResponse.json({ success: true, isBanned: false });
    }

    // Filter for active bans (handle both old and new schema)
    const now = new Date();
    const activeBans = banRecords.filter((ban: Record<string, unknown>) => {
      // Old schema: no is_active column, treat all as active
      // New schema: check is_active
      const isActive = ban.is_active === undefined || ban.is_active === true;
      if (!isActive) return false;

      // Check if ban has expired
      if (!ban.ban_until) return true; // Permanent ban
      return new Date(ban.ban_until as string) > now;
    });

    if (activeBans.length > 0) {
      const activeBan = activeBans[0] as Record<string, unknown>;

      // v130: Fetch the banner's name + role for display in the banned overlay
      let bannedByName: string | null = null;
      let bannedByRole: string | null = null;
      if (activeBan.banned_by) {
        const { data: bannerProfile } = await supabaseServer
          .from('users')
          .select('name, role')
          .eq('id', activeBan.banned_by as string)
          .maybeSingle();
        if (bannerProfile) {
          bannedByName = (bannerProfile as { name: string | null }).name;
          bannedByRole = (bannerProfile as { role: string | null }).role;
        }
      }

      // Auto-deactivate expired bans (new schema only)
      const expiredIds = banRecords
        .map((ban) => ban as Record<string, unknown>)
        .filter((r) => r.is_active !== undefined && r.ban_until && new Date(r.ban_until as string) <= now)
        .map((r) => r.id as string);
      if (expiredIds.length > 0) {
        await supabaseServer.from('banned_users').update({ is_active: false }).in('id', expiredIds);
      }

      return NextResponse.json({
        success: true,
        isBanned: true,
        ban: {
          id: activeBan.id,
          reason: activeBan.reason || null,
          bannedAt: activeBan.banned_at,
          banUntil: activeBan.ban_until || null,
          isPermanent: !activeBan.ban_until,
          bannedByName,
          bannedByRole,
        },
      });
    }

    // All bans are expired or inactive
    // Auto-deactivate expired bans (new schema only)
    const expiredIds = banRecords
      .map((ban) => ban as Record<string, unknown>)
      .filter((r) => r.is_active !== undefined && r.ban_until && new Date(r.ban_until as string) <= now)
      .map((r) => r.id as string);
    if (expiredIds.length > 0) {
      await supabaseServer.from('banned_users').update({ is_active: false }).in('id', expiredIds);
    }

    return NextResponse.json({ success: true, isBanned: false });
  } catch (error) {
    console.error('Check ban status error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
