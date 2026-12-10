import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { revokeSessionById } from '@/lib/session-registry';

/**
 * POST /api/auth/sessions/[id]/revoke
 *
 * End one of this account's own sessions. The id is the Supabase session id, which
 * is what the devices screen lists; it is only ever matched against rows that belong
 * to the caller.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id } = await params;
  const sessionId = decodeURIComponent(id || '').trim();
  if (!sessionId) {
    return NextResponse.json({ success: false, error: 'جلسة غير معروفة' }, { status: 400 });
  }

  const ended = await revokeSessionById(auth.user.id, sessionId);
  if (!ended) {
    return NextResponse.json({ success: false, error: 'الجلسة غير موجودة أو منتهية بالفعل' }, { status: 404 });
  }
  return NextResponse.json({ success: true });
}
