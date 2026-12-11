import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { endRequestSession } from '@/lib/session-registry';

/**
 * POST /api/auth/session/end
 *
 * Ends the session behind this request. The client calls it on sign-out, with the
 * token, before clearing it: a session that is only cleared in the browser keeps
 * holding the account for its full lifetime, which is exactly what made a second
 * sign-in look like a second device.
 *
 * Idempotent, and it never blocks the sign-out: a failure here leaves the session to
 * expire on its own.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const ended = await endRequestSession(request, auth.user.id, 'signout');
  return NextResponse.json({ success: true, ended });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
