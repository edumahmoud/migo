import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { getRequestSessionId, hasTelegramTwoFactor, isTelegramSessionVerified } from '@/lib/mfa-server';

/** GET /api/auth/2fa/status → { telegramEnabled, telegramVerified, telegramLinked } for the signed-in user. */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const userId = auth.user.id;
  const telegramEnabled = await hasTelegramTwoFactor(userId);
  const telegramVerified = telegramEnabled ? await isTelegramSessionVerified(userId, await getRequestSessionId(request)) : true;
  const { data: chat } = await supabaseServer.from('otp_codes').select('id')
    .eq('user_id', userId).eq('status', 'verified').not('telegram_chat_id', 'is', null).limit(1).maybeSingle();
  return NextResponse.json({ success: true, telegramEnabled, telegramVerified, telegramLinked: !!chat });
}
