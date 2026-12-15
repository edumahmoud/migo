import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { coinsRolloutState } from '@/lib/coins/rollout';

/**
 * GET /api/coins/status — is the Coins feature on in this environment?
 *
 * The menu entry is drawn only when this says yes, so a deployment without the flag (and with the
 * rollout blockers cleared) shows no Coins anywhere: the rail stays off until it is switched on
 * deliberately. It answers for any signed-in user — a coin balance is not tied to a course.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);
  const state = coinsRolloutState();
  return NextResponse.json({ enabled: state.enabled, blockers: state.blockers });
}
