import { NextRequest, NextResponse } from 'next/server';
import { scryptSync, timingSafeEqual, randomBytes, createHash } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { resolveTgLoginUser } from '@/lib/tg-login-identifier';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

/**
 * POST /api/auth/tg-login/verify  { identifier, code }
 * Checks the Telegram login code (hashed, 5 minutes, 5 tries, one use). On success returns a one-time token the client
 * trades for a normal Supabase session, the same way fingerprint login does.
 */
export async function POST(request: NextRequest) {
  const bad = NextResponse.json({ success: false, error: 'الكود غير صحيح أو انتهت صلاحيته' }, { status: 401 });
  const ip = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'tg-login-verify-ip' });
  if (!ip.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });
  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!/^\d{6}$/.test(code)) return bad;

  const user = await resolveTgLoginUser(body.identifier ?? body.email);
  if (!user) return bad;
  const { data: row } = await supabaseServer.from('otp_codes').select('id, code_hash, code_salt, expires_at, attempts, max_attempts')
    .eq('user_id', user.id).eq('purpose', 'login').eq('used', false).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!row || !row.code_hash || !row.code_salt || new Date(row.expires_at).getTime() < Date.now() || row.attempts >= row.max_attempts) return bad;
  // Atomic: increments only while attempts < max (concurrent guesses cannot beat the limit).
  const { data: claimedAttempt } = await supabaseServer.rpc('claim_otp_attempt', { p_id: row.id });
  if (claimedAttempt === null || claimedAttempt === undefined) return bad;

  const want = Buffer.from(row.code_hash, 'hex');
  const got = scryptSync(code, row.code_salt, 64);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return bad;
  // Atomic single use: only one concurrent request can consume the code.
  const { data: consumed } = await supabaseServer.rpc('consume_otp', { p_id: row.id });
  if (!consumed) return bad;

  const { data: link, error } = await supabaseServer.auth.admin.generateLink({ type: 'magiclink', email: user.email as string });
  const tokenHash = link?.properties?.hashed_token;
  if (error || !tokenHash) return NextResponse.json({ success: false, error: 'تعذر تسجيل الدخول' }, { status: 500 });
  // One-time proof that this sign-in was done with a Telegram code: the new session trades it at
  // /api/auth/2fa/otp-login so it does not get asked for a second code.
  const proof = randomBytes(24).toString('hex');
  await supabaseServer.from('otp_codes').insert({
    user_id: user.id, phone: user.phone || '-', purpose: 'tglogin-proof', status: 'otp_only',
    code_hash: createHash('sha256').update(proof).digest('hex'), code_salt: 'proof',
    expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
  });
  return NextResponse.json({ success: true, email: user.email, tokenHash, proof });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
