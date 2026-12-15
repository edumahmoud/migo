import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { getBalance } from '@/lib/coins/service';

/** GET /api/coins/balance — the caller's own coin balance. */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const balance = await getBalance(auth.user.id);
  return NextResponse.json({ success: true, balance });
}
