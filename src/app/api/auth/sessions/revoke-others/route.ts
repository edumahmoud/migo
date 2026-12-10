import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { revokeOtherSessions } from '@/lib/session-registry';

/**
 * POST /api/auth/sessions/revoke-others
 *
 * End every other session of this account and keep the one asking. This is the
 * "sign out everywhere else" button: the device doing it stays signed in.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const ended = await revokeOtherSessions(request, auth.user.id);
  return NextResponse.json({ success: true, ended });
}
