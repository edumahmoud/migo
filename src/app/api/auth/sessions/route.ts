import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { listRequestSessions } from '@/lib/session-registry';

/**
 * GET /api/auth/sessions
 *
 * The account's devices: where it is open, since when, and which of them is the
 * caller. Reachable even by a session that was refused, so a device that has been
 * turned away can still see the list and end the session that is holding the account.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const sessions = await listRequestSessions(request, auth.user.id);
  return NextResponse.json({ success: true, sessions });
}
