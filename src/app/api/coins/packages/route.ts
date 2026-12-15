import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { listPackages } from '@/lib/coins/service';

/** GET /api/coins/packages — the published packages this user may buy. */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const role = (await getUserRole(auth.user.id)) ?? 'student';
  const audience = role === 'teacher' ? 'teacher' : role === 'student' ? 'student' : 'both';
  const packages = await listPackages(audience);
  return NextResponse.json({ success: true, packages });
}
