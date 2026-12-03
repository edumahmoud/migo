import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';

/**
 * POST /api/auth/update-phone — DISABLED (v227).
 *
 * This endpoint used to write users.phone directly from the request body.
 * The settings phone-change flow passed a `code` the schema silently
 * dropped, so any authenticated user could bind ANY phone number to their
 * account with no Telegram verification at all.
 *
 * Phone numbers are now bound only by /api/auth/verify-otp, from the
 * verified otp_codes session, after the Telegram code is proven.
 * The phone a user wants to verify travels in the verification session
 * (POST /api/auth/initiate-telegram-verification, body { phone }), never
 * in the profile row.
 */
export async function POST(request: NextRequest) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 10, windowMs: 60 * 60_000, scope: 'auth-update-phone' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  return NextResponse.json(
    {
      success: false,
      error: 'تغيير رقم الهاتف يتم عبر التحقق من تليجرام فقط: ابدأ من زر "تغيير رقم الهاتف" في الإعدادات وأدخل الرمز المرسل إليك.',
    },
    { status: 410 }
  );
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
