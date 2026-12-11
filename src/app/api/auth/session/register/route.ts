import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';

/**
 * POST /api/auth/session/register
 *
 * The client calls this right after a sign-in and after a session is restored, so
 * the account learns immediately whether this device may stay open.
 *
 * It does no work of its own: authenticateRequest already registers the session and,
 * when the policy enforces one session, refuses a second device with 401 and the
 * message that says what to do. Reaching the response below means this session is
 * the one the account is open on.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
