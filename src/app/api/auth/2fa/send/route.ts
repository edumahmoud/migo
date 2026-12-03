import { NextRequest, NextResponse } from 'next/server';
import { randomBytes, scryptSync } from 'crypto';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { isBotConfigured, sendOtpViaBot } from '@/lib/telegram-bot';

/** POST /api/auth/2fa/send → sends a 6-digit code to the user's Telegram chat (the one linked at phone verification). */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const userId = auth.user.id;
  const rl = await checkRateLimitDistributed(request, { userId, maxRequests: 6, windowMs: 60 * 60_000, scope: '2fa-send' });
  if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });
  if (!isBotConfigured()) return NextResponse.json({ success: false, error: 'بوت تليجرام غير متاح حاليا' }, { status: 503 });

  const { data: chat } = await supabaseServer.from('otp_codes').select('telegram_chat_id, phone')
    .eq('user_id', userId).eq('status', 'verified').not('telegram_chat_id', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
  if (!chat?.telegram_chat_id) {
    return NextResponse.json({ success: false, error: 'حسابك غير مربوط ببوت تليجرام. وثّق رقم هاتفك عبر البوت أولا.' }, { status: 400 });
  }
  const code = (randomBytes(4).readUInt32BE(0) % 1_000_000).toString().padStart(6, '0');
  const salt = randomBytes(16).toString('hex');
  await supabaseServer.from('otp_codes').update({ used: true }).eq('user_id', userId).eq('purpose', '2fa').eq('used', false);
  const { error } = await supabaseServer.from('otp_codes').insert({
    user_id: userId, phone: chat.phone || '-', purpose: '2fa', status: 'otp_only',
    code_hash: scryptSync(code, salt, 64).toString('hex'), code_salt: salt,
    expires_at: new Date(Date.now() + 5 * 60_000).toISOString(), telegram_chat_id: chat.telegram_chat_id,
  });
  if (error) return NextResponse.json({ success: false, error: 'تعذر إرسال الكود' }, { status: 500 });
  const sent = await sendOtpViaBot(Number(chat.telegram_chat_id), code);
  if (!sent.sent) return NextResponse.json({ success: false, error: 'تعذر إرسال الكود على تليجرام' }, { status: 502 });
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
