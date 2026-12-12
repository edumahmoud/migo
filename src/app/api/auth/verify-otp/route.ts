import { isPhoneBlocked, BLOCKED_PHONE_MESSAGE } from '@/lib/blocked-phone';
import { normalizePhoneToE164 } from '@/lib/phone-utils';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { scryptSync, timingSafeEqual } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { getRateLimitHeaders } from '@/lib/api-security';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { OtpProviderRegistry } from '@/lib/messaging/otp/provider';
// Registers the Authevo adapter with the registry.
import '@/lib/messaging/authevo/adapter';

/**
 * POST /api/auth/verify-otp
 * Body: { code: string }
 *
 * Verifies the OTP code entered by the student.
 *
 * New flow (v74 — Bot API):
 *   - The student has clicked Start in Telegram, which triggered the
 *     webhook to generate + send the OTP via Bot API.
 *   - The OTP hash + chat_id are stored in the otp_codes row with
 *     status='otp_sent'.
 *   - This endpoint looks up the latest status='otp_sent' session,
 *     verifies the OTP, and on success transitions status='verified'
 *     + phone_verified=true + account_status='pending'.
 *
 * Security:
 *   - OTP is hashed with scrypt (never stored in plaintext).
 *   - Constant-time comparison (timingSafeEqual).
 *   - Max 5 attempts per session — then status='expired'.
 *   - Expired OTPs are rejected.
 *   - Used sessions are rejected (status='verified' → can't verify again).
 *   - Same response shape for all errors (no enumeration).
 */
const BodySchema = z.object({ code: z.string().trim().length(6) });

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  // SECURITY (audit #4): OTP guessing is only viable without attempt caps.
  // Distributed per-user limit: 10 verify attempts/minute.
  const rateLimit = await checkRateLimitDistributed(request, {
    userId: auth.user.id,
    maxRequests: 10,
    scope: 'verify-otp',
  });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: 'محاولات كثيرة جداً — حاول بعد قليل' },
      { status: 429, headers: getRateLimitHeaders(rateLimit.remaining, rateLimit.retryAfterMs) }
    );
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: 'الرمز غير صالح' }, { status: 400 });
  }

  // 1. Fetch user profile
  const { data: profile } = await supabaseServer
    .from('users')
    .select('id, account_status, phone, phone_verified')
    .eq('id', auth.user.id)
    .maybeSingle();

  if (!profile) {
    return NextResponse.json({ success: false, error: 'الملف الشخصي غير موجود' }, { status: 404 });
  }

  const p = profile as { id: string; account_status: string; phone: string | null; phone_verified: boolean };

  if (p.phone && await isPhoneBlocked(p.phone)) {
    return NextResponse.json({ success: false, error: BLOCKED_PHONE_MESSAGE }, { status: 403 });
  }

  // 2. Resilient OTP gate. v227: an active user changing their phone from
  // settings also lands here — they pass when a live otp_sent session exists
  // (checked below), because initiating a session IS the intent to verify.
  const needsOtp =
    p.account_status === 'pending_verification' ||
    (p.account_status === 'pending' && !p.phone_verified) ||
    p.account_status === 'active';

  if (!needsOtp) {
    return NextResponse.json({ success: false, error: 'حسابك لا يحتاج إلى التحقق من الهاتف' }, { status: 400 });
  }

  // 3. Find the latest otp_sent session for this user
  const { data: session } = await supabaseServer
    .from('otp_codes')
    .select('id, code_hash, code_salt, expires_at, attempts, max_attempts, status, phone, provider')
    .eq('user_id', p.id)
    .eq('status', 'otp_sent')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!session) {
    return NextResponse.json(
      { success: false, error: 'لا يوجد رمز تحقق نشط. افتح Telegram واضغط Start أولاً.' },
      { status: 404 }
    );
  }

  const s = session as {
    id: string;
    code_hash: string | null;
    code_salt: string | null;
    expires_at: string | null;
    attempts: number;
    max_attempts: number;
    status: string;
    phone: string | null;
    provider: string | null;
  };

  // 4. Check expiry
  if (!s.expires_at || new Date(s.expires_at) <= new Date()) {
    await supabaseServer
      .from('otp_codes')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', s.id);
    return NextResponse.json(
      { success: false, error: 'انتهت صلاحية الرمز. اطلب رمزاً جديداً.' },
      { status: 410 }
    );
  }

  // 5. Check attempt limit
  if (s.attempts >= s.max_attempts) {
    await supabaseServer
      .from('otp_codes')
      .update({ status: 'expired', updated_at: new Date().toISOString() })
      .eq('id', s.id);
    return NextResponse.json(
      { success: false, error: 'تجاوزت الحد الأقصى من المحاولات. اطلب رمزاً جديداً.' },
      { status: 429 }
    );
  }

  // 6. Increment attempts (race-condition prevention)
  const { data: claimedAttempt } = await supabaseServer.rpc('claim_otp_attempt', { p_id: s.id });
  if (claimedAttempt === null || claimedAttempt === undefined) {
    return NextResponse.json(
      { success: false, error: 'تجاوزت الحد الأقصى من المحاولات. اطلب رمزاً جديداً.' },
      { status: 429 }
    );
  }

  // 7. Check the code. Authevo generated and holds the code for its own rows, so there
  // is nothing local to hash-compare: we ask Authevo, and a wrong or expired code comes
  // back as OTP_NOT_FOUND. Every other row keeps the local scrypt comparison.
  const provider = s.provider ? OtpProviderRegistry.get(s.provider) : null;
  if (provider?.generatesCode && provider.verify) {
    const phone = s.phone ?? p.phone;
    if (!phone) {
      return NextResponse.json({ success: false, error: 'لا يوجد رقم هاتف للتحقق' }, { status: 400 });
    }
    const checked = await provider.verify(phone, parsed.data.code);
    if (!checked.ok || !checked.verified) {
      const expired = !checked.ok && checked.code === 'OTP_NOT_FOUND';
      return NextResponse.json(
        { success: false, error: expired ? 'الرمز غير صحيح أو انتهت صلاحيته' : 'تعذر التحقق من الرمز — حاول تاني' },
        { status: 400 },
      );
    }
  } else {
    if (!s.code_hash || !s.code_salt) {
      return NextResponse.json({ success: false, error: 'الرمز غير متاح' }, { status: 400 });
    }
    const expectedHash = Buffer.from(s.code_hash, 'hex');
    const actualHash = scryptSync(parsed.data.code, s.code_salt, 64);
    const isMatch = expectedHash.length === actualHash.length && timingSafeEqual(expectedHash, actualHash);

    if (!isMatch) {
      return NextResponse.json({ success: false, error: 'الرمز غير صحيح' }, { status: 400 });
    }
  }

  // 8. Success — atomic transition status='otp_sent' → 'verified'
  //    (prevents double-verification)
  const { data: claimed } = await supabaseServer
    .from('otp_codes')
    .update({
      status: 'verified',
      used: true,
      updated_at: new Date().toISOString(),
    })
    .eq('id', s.id)
    .eq('status', 'otp_sent') // conditional — only if still otp_sent
    .select('id')
    .maybeSingle();

  if (!claimed) {
    // Race condition — another verify call already processed this
    return NextResponse.json(
      { success: false, error: 'تم التحقق من هذا الرمز بالفعل.' },
      { status: 409 }
    );
  }

  // 9. v227: the phone is bound to the account ONLY here, after the code is
  //    proven — from the verified session row, never from the request body.
  const sessionPhone = s.phone ? normalizePhoneToE164(s.phone) || s.phone : null;
  if (!sessionPhone) {
    return NextResponse.json(
      { success: false, error: 'جلسة التحقق لا تحمل رقماً. ابدأ التحقق من جديد.' },
      { status: 400 }
    );
  }

  // Re-check uniqueness at bind time: another account may have verified the
  // same number while this session was open.
  const { data: phoneHolders } = await supabaseServer
    .from('users')
    .select('id, phone')
    .not('phone', 'is', null)
    .neq('id', p.id);
  const clash = (phoneHolders || []).some(
    (u: { id: string; phone: string | null }) =>
      u.phone && (normalizePhoneToE164(u.phone) || u.phone) === sessionPhone
  );
  if (clash) {
    return NextResponse.json(
      { success: false, error: 'هذا الرقم أصبح مرتبطاً بحساب آخر. استخدم رقماً آخر وتحقق منه.' },
      { status: 409 }
    );
  }

  const wasPending =
    p.account_status === 'pending_verification' || p.account_status === 'pending';
  await supabaseServer
    .from('users')
    .update({
      phone: sessionPhone,
      phone_verified: true,
      phone_confirmed_at: new Date().toISOString(),
      ...(wasPending ? { account_status: 'pending' } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', p.id);

  return NextResponse.json({
    success: true,
    message: 'تم التحقق من رقم هاتفك بنجاح. يمكنك الآن تفعيل حسابك.',
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
