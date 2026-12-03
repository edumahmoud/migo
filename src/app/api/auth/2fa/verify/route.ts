import { NextRequest, NextResponse } from 'next/server';
import { scryptSync, timingSafeEqual } from 'crypto';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { getRequestSessionId, hasTelegramTwoFactor, invalidateTgCache } from '@/lib/mfa-server';

/**
 * POST /api/auth/2fa/verify { code, enable? }
 * Checks the Telegram code (hashed, 5 minutes, 5 tries, one use). Marks THIS session as verified.
 * With enable=true (from Settings) it also turns Telegram 2FA on, only after a correct code, and only when no
 * authenticator is enrolled.
 */
export async function POST(request: NextRequest) {
  const bad = NextResponse.json({ success: false, error: 'الرمز غير صحيح أو انتهت صلاحيته' }, { status: 401 });
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const userId = auth.user.id;
  const rl = await checkRateLimitDistributed(request, { userId, maxRequests: 20, windowMs: 10 * 60_000, scope: '2fa-verify' });
  if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const enable = body.enable === true;
  if (!/^\d{6}$/.test(code)) return bad;

  if (enable) {
    const { data: f } = await supabaseServer.auth.admin.mfa.listFactors({ userId });
    if ((f?.factors ?? []).some((x) => x.factor_type === 'totp' && x.status === 'verified')) {
      return NextResponse.json({ success: false, error: 'عطّل رمز المصادقة (Authenticator) أولا ثم فعّل تليجرام' }, { status: 409 });
    }
  } else if (!(await hasTelegramTwoFactor(userId))) {
    return NextResponse.json({ success: false, error: 'المصادقة عبر تليجرام غير مفعلة' }, { status: 400 });
  }

  const { data: row } = await supabaseServer.from('otp_codes').select('id, code_hash, code_salt, expires_at, attempts, max_attempts')
    .eq('user_id', userId).eq('purpose', '2fa').eq('used', false).order('created_at', { ascending: false }).limit(1).maybeSingle();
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

  const sid = await getRequestSessionId(request);
  if (enable) {
    const { error } = await supabaseServer.from('user_tg_2fa').upsert({ user_id: userId });
    if (error) return NextResponse.json({ success: false, error: 'تعذر التفعيل' }, { status: 500 });
    invalidateTgCache(userId);
  }
  if (sid) {
    await supabaseServer.from('tg_2fa_sessions').upsert({ session_id: sid, user_id: userId, verified_at: new Date().toISOString() });
  }
  // Keep the table small: drop this user's verifications older than 60 days.
  await supabaseServer.from('tg_2fa_sessions').delete().eq('user_id', userId).lt('verified_at', new Date(Date.now() - 60 * 86400_000).toISOString());
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
