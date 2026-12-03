import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { createHash } from 'crypto';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { getRequestSessionId } from '@/lib/mfa-server';

/**
 * POST /api/auth/2fa/otp-login { proof }
 * A session that was created by signing in with a Telegram code already proved the person controls that
 * Telegram account, so it counts as having passed the second-factor step (no second code).
 * The proof is one-time, 2 minutes, bound to the user, and only issued by /api/auth/tg-login/verify.
 */
export async function POST(request: NextRequest) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'auth-2fa-otp-login' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const proof = typeof body.proof === 'string' ? body.proof.slice(0, 100) : '';
  const sid = await getRequestSessionId(request);
  if (!proof || !sid) return NextResponse.json({ success: false }, { status: 400 });
  const hash = createHash('sha256').update(proof).digest('hex');
  const { data: row } = await supabaseServer.from('otp_codes').select('id, expires_at')
    .eq('user_id', auth.user.id).eq('purpose', 'tglogin-proof').eq('used', false).eq('code_hash', hash).maybeSingle();
  if (!row || new Date(row.expires_at).getTime() < Date.now()) return NextResponse.json({ success: false }, { status: 401 });
  const { data: consumedProof } = await supabaseServer.rpc('consume_otp', { p_id: row.id });
  if (!consumedProof) return NextResponse.json({ success: false }, { status: 400 });
  await supabaseServer.from('tg_2fa_sessions').upsert({ session_id: sid, user_id: auth.user.id, verified_at: new Date().toISOString() });
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
