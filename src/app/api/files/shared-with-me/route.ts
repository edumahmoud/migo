import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { fetchAllPages } from '@/lib/db-batch';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse, verifyOwnership } from '@/lib/auth-helpers';

export async function GET(request: NextRequest) {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authErrorResponse(authResult);

  try {
    // Verify x-user-id header matches the authenticated user (if present)
    const headerUserId = request.headers.get('x-user-id');
    if (headerUserId) {
      const ownershipError = verifyOwnership(authResult.user.id, headerUserId);
      if (ownershipError) return authErrorResponse(ownershipError);
    }

    const userId = authResult.user.id;

    // Use service role client to bypass RLS on file_shares
    const { data: shares, error } = await supabaseServer
      .from('file_shares')
      .select('id, file_id, shared_by, shared_with, permission, created_at')
      .eq('shared_with', userId)
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: API_ERRORS.SHARES_FETCH_FAILED, code: 'SHARES_FETCH_FAILED' }, { status: 500 });
    }

    const shareList = shares || [];
    const fileIds = [...new Set(shareList.map((x) => x.file_id))];
    const sharerIds = [...new Set(shareList.map((x) => x.shared_by))];

    // One query per table for the whole list (instead of 3+ per share).
    const [filesRes, sharersRes, allSharesRes] = shareList.length
      ? await Promise.all([
          supabaseServer.from('user_files').select('*').in('id', fileIds),
          supabaseServer.from('users').select('id, name, avatar_url, role, title_id, gender').in('id', sharerIds),
          fetchAllPages<{ id: string; file_id: string; shared_with: string; permission: string }>((f, t) => supabaseServer.from('file_shares').select('id, file_id, shared_with, permission').in('file_id', fileIds).neq('shared_with', userId).order('id').range(f, t)).then((rows) => ({ data: rows })),
        ])
      : [{ data: [] }, { data: [] }, { data: [] }];
    const fileMap = new Map((filesRes.data || []).map((f: { id: string }) => [f.id, f]));
    const sharerMap = new Map((sharersRes.data || []).map((u: { id: string }) => [u.id, u]));
    const othersByFile = new Map<string, { id: string; shared_with: string; permission: string }[]>();
    for (const fs of (allSharesRes.data || []) as { id: string; file_id: string; shared_with: string; permission: string }[]) {
      const arr = othersByFile.get(fs.file_id) || [];
      arr.push(fs);
      othersByFile.set(fs.file_id, arr);
    }
    const recipientIds = [...new Set((allSharesRes.data || []).map((x: { shared_with: string }) => x.shared_with))];
    const recipientRes = recipientIds.length
      ? await supabaseServer.from('users').select('id, name, avatar_url, role, title_id, gender').in('id', recipientIds)
      : { data: [] };
    const profileMap = new Map((recipientRes.data || []).map((u: { id: string }) => [u.id, u]));

    const enriched = [];
    for (const share of shareList) {
      const fileData = fileMap.get(share.file_id);
      const sharerProfile = sharerMap.get(share.shared_by);
      const allFileShares = othersByFile.get(share.file_id) || [];
      const otherRecipients: { id: string; name: string; avatar_url: string | null; role: string; title_id: string | null; gender: string | null; permission: string }[] = [];
      for (const fs of allFileShares) {
        const rp = profileMap.get(fs.shared_with) as { id: string; name: string; avatar_url: string | null; role: string; title_id: string | null; gender: string | null } | undefined;
        if (rp) {
          otherRecipients.push({ id: rp.id, name: rp.name, avatar_url: rp.avatar_url, role: rp.role, title_id: rp.title_id, gender: rp.gender, permission: fs.permission });
        }
      }
      if (fileData) {
        enriched.push({
          ...fileData,
          shared_by_user: sharerProfile || undefined,
          shared_at: share.created_at,
          permission: share.permission,
          other_recipients: otherRecipients,
          total_recipients_count: allFileShares.length + 1, // +1 for current user
        });
      }
    }

    return NextResponse.json({ shares: enriched });
  } catch (error) {
    console.error('Fetch shared files error:', error);
    return NextResponse.json({ error: API_ERRORS.UNEXPECTED_ERROR, code: 'UNEXPECTED_ERROR' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
