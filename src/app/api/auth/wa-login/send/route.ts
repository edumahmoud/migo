import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { resolveTgLoginUser } from '@/lib/tg-login-identifier';
import { getMessagingChannel } from '@/lib/messaging/channel';
import { waLoginEnabled } from '@/lib/messaging/wa-login-flag';
import { OtpProviderRegistry } from '@/lib/messaging/otp/provider';
import '@/lib/messaging/authevo/adapter';

/**
 * POST /api/auth/wa-login/send  { identifier }  (email, user code or the registered phone)
 *
 * Sends a sign-in code on WhatsApp to the phone the account ALREADY verified. The number is never
 * taken from the request and never changed here — a sign-in code may only go where verification
 * already proved the owner.
 *
 * The answer is always the same sentence, whether or not an account matched, so this cannot be used
 * to find out which emails or numbers exist.
 */
export async function POST(request: NextRequest) {
  const generic = NextResponse.json({ success: true, message: 'إذا كان رقمك متأكدًا على واتساب فسيصلك رمز عليه' });

  const ip = await checkRateLimitDistributed(request, { maxRequests: 10, windowMs: 10 * 60_000, scope: 'wa-login-send-ip' });
  if (!ip.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });

  // Off unless the policy is explicitly switched on, and never while another channel is selected.
  if (!waLoginEnabled()) return generic;
  if ((await getMessagingChannel()) !== 'authevo') return generic;
  const provider = OtpProviderRegistry.get('authevo');
  if (!provider?.generatesCode) return generic;

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const user = await resolveTgLoginUser(body.identifier ?? body.email);
  if (!user || !user.phone_verified || !user.phone) return generic;

  const per = await checkRateLimitDistributed(request, { userId: user.id, maxRequests: 5, windowMs: 60 * 60_000, scope: 'wa-login-send-user' });
  if (!per.allowed) return generic;

  const sent = await provider.send({ phone: user.phone, language: 'ar' });
  if (!sent.ok) {
    // Never say why to the caller: the reason is for our logs only.
    console.warn('[wa-login/send] provider refused:', sent.code);
    return generic;
  }

  // One live login code per account: retire the previous ones first.
  await supabaseServer.from('otp_codes').update({ used: true }).eq('user_id', user.id).eq('purpose', 'login').eq('used', false);
  const { error } = await supabaseServer.from('otp_codes').insert({
    user_id: user.id,
    phone: user.phone,
    purpose: 'login',
    status: 'otp_sent',
    provider: provider.providerId,
    provider_message_id: sent.messageId,
    expires_at: new Date(Date.now() + sent.expiresIn * 1000).toISOString(),
    max_attempts: 5,
    used: false,
  });
  if (error) console.error('[wa-login/send] session insert failed:', error.message);
  return generic;
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
