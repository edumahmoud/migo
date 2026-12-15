import { NextRequest, NextResponse } from 'next/server';
import { randomBytes, createHash } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { resolveTgLoginUser } from '@/lib/tg-login-identifier';
import { OtpProviderRegistry } from '@/lib/messaging/otp/provider';
import { waLoginEnabled } from '@/lib/messaging/wa-login-flag';
import { apiNotFound } from '@/lib/api-not-found';
import '@/lib/messaging/authevo/adapter';

/**
 * POST /api/auth/wa-login/verify  { identifier, code }
 *
 * Checks a WhatsApp sign-in code. Authevo generated it and checks it; we never see the code itself.
 * On success it returns a one-time token the client trades for a normal session, exactly like the
 * Telegram code path, plus the proof that lets the new session skip a second code.
 *
 * Every failure gives the same answer, so it says nothing about whether the account exists.
 */
export async function POST(request: NextRequest) {
  const bad = NextResponse.json({ success: false, error: 'الرمز غير صحيح أو انتهت صلاحيته' }, { status: 401 });

  const ip = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'wa-login-verify-ip' });
  if (!ip.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (!/^\d{4,8}$/.test(code)) return bad;

  if (!waLoginEnabled()) return bad;
  const provider = OtpProviderRegistry.get('authevo');
  if (!provider?.generatesCode || !provider.verify) return bad;

  const user = await resolveTgLoginUser(body.identifier ?? body.email);
  if (!user || !user.phone_verified || !user.phone) return bad;

  // The session must be one we opened for this account: a code is only checked against its own row.
  const { data: row } = await supabaseServer.from('otp_codes')
    .select('id, expires_at, attempts, max_attempts')
    .eq('user_id', user.id).eq('purpose', 'login').eq('used', false).eq('provider', provider.providerId)
    .order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!row) return bad;
  if (new Date(row.expires_at).getTime() < Date.now()) return bad;
  if (Number(row.attempts ?? 0) >= Number(row.max_attempts ?? 5)) return bad;

  // Count the attempt before asking the provider, so a wrong code cannot be retried for free.
  const { data: claimed } = await supabaseServer.rpc('claim_otp_attempt', { p_id: row.id });
  if (claimed === null || claimed === undefined) return bad;

  const result = await provider.verify(user.phone, code);
  if (!result.ok || !result.verified) return bad;

  // Single use: only one request can consume the code.
  const { data: consumed } = await supabaseServer.rpc('consume_otp', { p_id: row.id });
  if (!consumed) return bad;

  const { data: link, error } = await supabaseServer.auth.admin.generateLink({ type: 'magiclink', email: user.email as string });
  const tokenHash = link?.properties?.hashed_token;
  if (error || !tokenHash) return NextResponse.json({ success: false, error: 'تعذر تسجيل الدخول' }, { status: 500 });

  // Same one-time proof the Telegram path issues, so the 2FA gate is not asked for a second code.
  const proof = randomBytes(24).toString('hex');
  await supabaseServer.from('otp_codes').insert({
    user_id: user.id, phone: user.phone, purpose: 'tglogin-proof', status: 'otp_only',
    code_hash: createHash('sha256').update(proof).digest('hex'), code_salt: 'proof',
    expires_at: new Date(Date.now() + 2 * 60_000).toISOString(),
  });
  return NextResponse.json({ success: true, email: user.email, tokenHash, proof });
}

export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
