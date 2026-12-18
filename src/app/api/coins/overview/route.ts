import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse, getUserRole } from '@/lib/auth-helpers';
import { getBalance, listPackages } from '@/lib/coins/service';
import { coinsRolloutState } from '@/lib/coins/rollout';

/**
 * GET /api/coins/overview — everything the Coins surface needs, in one round trip.
 *
 * WHY: the page used to fire three separate serverless functions (status, balance, packages).
 * Each one is a cold start of its own on a quiet deployment, and the buyer paid that three times
 * over before anything appeared. One call, one cold start, one response.
 *
 * Settling is deliberately NOT done here: it asks the provider and can take seconds, and the
 * balance must never wait for it. The page calls /api/coins/settle-pending alongside this and
 * re-reads the balance only when that reports a credit.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  const state = coinsRolloutState();
  if (!state.enabled) {
    return NextResponse.json({ success: true, enabled: false, blockers: state.blockers, balance: 0, packages: [] });
  }

  const role = (await getUserRole(auth.user.id)) ?? 'student';

  // An administrative account reads its balance and nothing else: no packages, because
  // checkout refuses it (see /api/coins/checkout). Students and teachers keep theirs.
  if (['admin', 'superadmin', 'registration_agent'].includes(role)) {
    const balance = await getBalance(auth.user.id);
    return NextResponse.json({ success: true, enabled: true, balance, packages: [], purchasable: false });
  }

  const audience = role === 'teacher' ? 'teacher' : role === 'student' ? 'student' : 'both';

  const [balance, packages] = await Promise.all([getBalance(auth.user.id), listPackages(audience)]);

  return NextResponse.json({ success: true, enabled: true, balance, packages });
}
