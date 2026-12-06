import { NextResponse } from 'next/server';
import { supabaseServer, getSupabaseServerClient } from '@/lib/supabase-server';
import { PROFILE_VISIBILITY_ALL, resolveProfileVisibility } from '@/lib/profile-visibility';

// Auth helper
async function getAuthUser(request: Request) {
  let authUser = null;
  const authHeader = request.headers.get('authorization');
  if (authHeader?.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    const { data: { user }, error } = await supabaseServer.auth.getUser(token);
    if (!error && user) authUser = user;
  }
  if (!authUser) {
    try {
      const serverClient = await getSupabaseServerClient();
      const { data: { user }, error } = await serverClient.auth.getUser();
      if (!error && user) authUser = user;
    } catch {}
  }
  return authUser;
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ userId: string }> }
) {
  try {
    const { userId } = await params;
    const authUser = await getAuthUser(request);

    // SECURITY (audit #8): profiles (name/role/avatar/files) were readable
    // with NO authentication, enabling anonymous bulk scraping of every
    // user's public data by enumerating IDs. Require a logged-in caller.
    if (!authUser) {
      return NextResponse.json({ error: 'يجب تسجيل الدخول أولاً' }, { status: 401 });
    }

    // Fetch user profile - try with username first, fallback without
    // SECURITY: only expose student_code/teacher_code to the profile owner.
    // These codes are activation secrets — leaking them lets an attacker
    // link students to teachers without auth.
    let profile = null;
    const isOwner = authUser?.id === userId;
    const codeFields = isOwner ? ', student_code, teacher_code' : '';
    // v237/v238: contact details and the rest of the profile are read here and
    // stripped below according to the owner's visibility settings.
    const contactFields = ', email, phone, show_email, show_phone, show_stats, account_status, status, profile_visibility';
    const { data: profileWithUsername, error: profileError } = await supabaseServer
      .from('users')
      .select(`id, name, username, role, avatar_url, title_id, gender, created_at${codeFields}${contactFields}`)
      .eq('id', userId)
      .single();

    if (profileError) {
      // If username column doesn't exist, try without it
      if (profileError.message?.includes('username') || profileError.code === 'PGRST204') {
        const { data: profileNoUsername, error: fallbackError } = await supabaseServer
          .from('users')
          .select(`id, name, role, avatar_url, title_id, gender, created_at${codeFields}${contactFields}`)
          .eq('id', userId)
          .single();

        if (fallbackError || !profileNoUsername) {
          return NextResponse.json({ error: 'المستخدم غير موجود' }, { status: 404 });
        }
        // Spread requires an object type. Cast through `unknown` to
        // satisfy TypeScript's strict spread check (the .single() data
        // type is a complex ParserError-typed union that doesn't narrow
        // cleanly after the !profileNoUsername check).
        profile = { ...(profileNoUsername as unknown as Record<string, unknown>), username: null };
      } else {
        return NextResponse.json({ error: 'المستخدم غير موجود' }, { status: 404 });
      }
    } else {
      profile = profileWithUsername;
    }

    // v238: the owner decides which items a visitor sees. The owner sees their
    // own profile in full and admins always see everything.
    let visibility = resolveProfileVisibility(profile as Parameters<typeof resolveProfileVisibility>[0]);
    if (isOwner) {
      visibility = { ...PROFILE_VISIBILITY_ALL };
    } else {
      const { data: viewerRow } = await supabaseServer
        .from('users')
        .select('role')
        .eq('id', authUser.id)
        .maybeSingle();
      const viewerRole = (viewerRow as { role?: string } | null)?.role ?? '';
      if (viewerRole === 'admin' || viewerRole === 'superadmin') {
        visibility = { ...PROFILE_VISIBILITY_ALL };
      } else {
        const row = profile as unknown as Record<string, unknown>;
        if (!visibility.email) delete row.email;
        if (!visibility.phone) delete row.phone;
        if (!visibility.joined) delete row.created_at;
        if (!visibility.status) delete row.account_status;
        if (!visibility.presence) delete row.status;
      }
    }

    // Fetch public files
    const { data: publicFiles, error: filesError } = await supabaseServer
      .from('user_files')
      .select('id, file_name, file_type, file_size, created_at')
      .eq('user_id', userId)
      .eq('visibility', 'public')
      .order('created_at', { ascending: false });

    if (filesError) {
      console.error('[profile] Error fetching files:', filesError);
    }

    const files = visibility.files ? (publicFiles || []) : [];

    // If the requester is viewing someone else's profile, check their file request statuses
    let fileRequestStatuses: Record<string, { status: string; requestId: string }> = {};
    if (authUser && authUser.id !== userId && files.length > 0) {
      const fileIds = files.map((f: { id: string }) => f.id);
      const { data: myRequests } = await supabaseServer
        .from('file_requests')
        .select('id, file_id, status')
        .eq('requester_id', authUser.id)
        .in('file_id', fileIds);

      if (myRequests && myRequests.length > 0) {
        for (const req of myRequests) {
          fileRequestStatuses[req.file_id] = {
            status: req.status,
            requestId: req.id,
          };
        }
      }
    }

    return NextResponse.json({
      profile,
      publicFiles: files,
      fileRequestStatuses,
      visibility,
    });
  } catch (err) {
    console.error('[profile] Unexpected error:', err);
    return NextResponse.json({ error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
