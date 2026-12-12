import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { randomBytes, scryptSync } from 'crypto';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { getRateLimitHeaders } from '@/lib/api-security';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { normalizePhoneToE164 } from '@/lib/phone-utils';
import { isPhoneBlocked, BLOCKED_PHONE_MESSAGE } from '@/lib/blocked-phone';
import { isBotConfigured, getBotUsername } from '@/lib/telegram-bot';
import { getMessagingChannel } from '@/lib/messaging/channel';
import { OtpProviderRegistry } from '@/lib/messaging/otp/provider';
import { decideSendOutcome } from '@/lib/messaging/authevo/outcome';
// Registers the Authevo adapter with the registry.
import '@/lib/messaging/authevo/adapter';

/**
 * POST /api/auth/initiate-telegram-verification
 *
 * Creates a new verification session. Returns a deep link the user
 * should open in Telegram. The webhook at /api/telegram/webhook will
 * receive the user's /start <VERIFY_TOKEN> message, generate the OTP,
 * and send it via the Bot API.
 *
 * Flow:
 *   1. This endpoint creates an otp_codes row with:
 *      - verify_token_hash + verify_token_salt
 *      - status='pending_start'
 *      - verify_expires_at = now + 10 minutes
 *   2. Returns the deep_link: https://t.me/BOT_USERNAME?start=VERIFY_TOKEN
 *   3. Frontend polls /api/auth/verification-status until status='otp_sent'.
 *
 * Security:
 *   - VERIFY_TOKEN is 32 random bytes (256 bits of entropy).
 *   - Stored as scrypt hash + random salt — never in plaintext.
 *   - Session expires in 10 minutes.
 *   - Max 5 sessions per user per hour (rate limit).
 *   - Any previous pending_start session is expired before creating
 *     a new one (prevents confusion).
 *
 * Body: optional { phone?: string } — if provided, updates the user's
 * stored phone (used by the "fix my phone" button on the OTP page).
 */
const VERIFY_TOKEN_BYTES = 32;
const VERIFY_SESSION_MINUTES = 10;
const MAX_SESSIONS_PER_HOUR = 5;

const BodySchema = z.object({
  phone: z.string().trim().min(8).max(20).optional(),
}).optional();

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return authErrorResponse(auth);

  // SECURITY (audit #4): OTP issuance must be capped or the bot/channel
  // can be abused to spam codes. Distributed per-user limit: 5/minute.
  const rateLimit = await checkRateLimitDistributed(request, {
    userId: auth.user.id,
    maxRequests: 5,
    scope: 'initiate-telegram-verification',
  });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: 'محاولات كثيرة جداً — حاول بعد قليل' },
      { status: 429, headers: getRateLimitHeaders(rateLimit.remaining, rateLimit.retryAfterMs) }
    );
  }

  // Parse optional body (phone for update)
  let bodyPhone: string | undefined;
  let rawMode: string | undefined;
  try {
    const raw = await request.json() as Record<string, unknown>;
    rawMode = raw?.mode as string | undefined;
    const parsed = BodySchema.safeParse(raw);
    if (parsed.success && parsed.data?.phone) {
      bodyPhone = parsed.data.phone;
    }
  } catch {
    // body is optional — ignore parse errors
  }

  // 1. Fetch user profile
  const { data: profile, error: profileErr } = await supabaseServer
    .from('users')
    .select('id, phone, account_status, phone_verified')
    .eq('id', auth.user.id)
    .maybeSingle();

  if (profileErr) {
    return NextResponse.json({ success: false, error: profileErr.message }, { status: 500 });
  }
  if (!profile) {
    return NextResponse.json({ success: false, error: 'الملف غير موجود' }, { status: 404 });
  }

  const p = profile as { id: string; phone: string | null; account_status: string; phone_verified: boolean };

  // 2. Resilient OTP gate
  // v110: Allow phone change for ACTIVE users (from settings page).
  // When mode='phone_change', bypass the account_status check.
  const isPhoneChange = rawMode === 'phone_change';
  const needsOtp = isPhoneChange ||
    p.account_status === 'pending_verification' ||
    (p.account_status === 'pending' && !!p.phone && p.phone_verified === false);

  if (!needsOtp) {
    return NextResponse.json(
      { success: false, error: 'حسابك لا يحتاج إلى التحقق' },
      { status: 400 }
    );
  }

  // 3. Resolve phone (body > signup metadata > profile). v227: the number is
  // NEVER written to public.users here — it lives only in this verification
  // session (otp_codes.phone) and is bound to the account by verify-otp
  // after the code is proven.
  let phoneToUse = p.phone;
  if (!phoneToUse) {
    // Self-registered accounts keep their signup phone in auth metadata
    // until it is verified (v227: the profile row stays phoneless until then).
    try {
      const { data: authUserData } = await supabaseServer.auth.admin.getUserById(p.id);
      const metaPhone = (authUserData?.user?.user_metadata as Record<string, unknown> | undefined)?.phone;
      if (typeof metaPhone === 'string' && metaPhone.trim()) {
        phoneToUse = normalizePhoneToE164(metaPhone) || metaPhone.trim();
      }
    } catch (e) {
      console.warn('[initiate-telegram-verification] metadata phone read failed:', e instanceof Error ? e.message : e);
    }
  }
  if (bodyPhone) {
    const normalized = normalizePhoneToE164(bodyPhone);
    if (normalized) {
      if (await isPhoneBlocked(normalized)) {
        return NextResponse.json({ success: false, error: BLOCKED_PHONE_MESSAGE }, { status: 403 });
      }
      phoneToUse = normalized;
    } else {
      return NextResponse.json(
        { success: false, error: 'صيغة رقم الهاتف غير صالحة. مثال: +201555614624 أو 01555614624' },
        { status: 400 }
      );
    }
  }
  if (!phoneToUse) {
    return NextResponse.json(
      { success: false, error: 'لا يوجد رقم هاتف مرتبط بحسابك. حدّث رقمك أولاً.' },
      { status: 400 }
    );
  }

  // 4. Rate limit: max 5 sessions per user per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const { count } = await supabaseServer
    .from('otp_codes')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', p.id)
    .gte('created_at', oneHourAgo);

  if ((count ?? 0) >= MAX_SESSIONS_PER_HOUR) {
    return NextResponse.json(
      { success: false, error: 'تجاوزت الحد الأقصى من جلسات التحقق في هذه الساعة. حاول لاحقاً.' },
      { status: 429 }
    );
  }

  // 4b. WhatsApp (Authevo) path. Authevo generates and checks the code itself, so the
  // row keeps only the provider and its message id — no local code and no hash. When
  // WhatsApp is not available for this number, the Telegram link below still works.
  const channel = await getMessagingChannel();
  // SMS is selectable in settings, but no SMS phone-OTP adapter is configured.
  // Do not silently start Telegram for an explicitly selected SMS channel.
  if (channel === 'sms') {
    return NextResponse.json({ success: false, code: 'SMS_OTP_UNAVAILABLE', error: 'التحقق عبر الرسائل النصية غير متاح حاليًا.' }, { status: 503 });
  }
  const otpProvider = channel === 'telegram' ? null : OtpProviderRegistry.get(channel);
  if (channel === 'authevo' && !otpProvider?.generatesCode) {
    return NextResponse.json({ success: false, code: 'WHATSAPP_OTP_UNAVAILABLE', error: 'التحقق عبر واتساب غير متاح حاليًا.' }, { status: 503 });
  }
  if (otpProvider?.generatesCode) {
    const sent = await otpProvider.send({ phone: phoneToUse, language: 'ar' });
    const outcome = decideSendOutcome(sent);

    if (outcome.kind === 'sent' && sent.ok) {
      const expiresAt = new Date(Date.now() + sent.expiresIn * 1000).toISOString();
      const { data: waSession, error: waErr } = await supabaseServer
        .from('otp_codes')
        .insert({
          user_id: p.id,
          phone: phoneToUse,
          status: 'otp_sent',
          provider: otpProvider.providerId,
          provider_message_id: sent.messageId,
          expires_at: expiresAt,
          max_attempts: 5,
          used: false,
        })
        .select('id')
        .single();

      if (waErr) {
        console.error('[initiate-telegram-verification] authevo insert failed:', waErr);
        return NextResponse.json({ success: false, error: 'تعذر تجهيز جلسة التحقق. حاول تاني.' }, { status: 500 });
      }

      return NextResponse.json({
        success: true,
        channel: otpProvider.providerId,
        session_id: (waSession as { id: string }).id,
        message_id: sent.messageId,
        expires_in: sent.expiresIn,
        cooldown_seconds: sent.cooldownSeconds,
        message: 'بعتنالك كود على واتساب. اكتبه هنا.',
      });
    }

    if (outcome.kind === 'already_pending') {
      return NextResponse.json({ success: false, code: 'OTP_ALREADY_PENDING', error: outcome.message }, { status: 409 });
    }
    if (outcome.kind === 'rate_limited') {
      return NextResponse.json(
        { success: false, code: 'RATE_LIMIT_EXCEEDED', retry_after_seconds: outcome.retryAfterSeconds, error: outcome.message },
        { status: 429, headers: getRateLimitHeaders(0, outcome.retryAfterSeconds * 1000) },
      );
    }
    if (outcome.kind === 'rejected') {
      return NextResponse.json({ success: false, error: outcome.message }, { status: outcome.status });
    }
    // fallback_telegram: carry on to the Telegram session below, and tell the screen why.
    if (outcome.kind === 'fallback_telegram') {
      console.warn('[initiate-telegram-verification] otp provider fallback:', outcome.reason);
    }
  }

  if (!isBotConfigured()) {
    return NextResponse.json(
      {
        success: false,
        error: 'البوت غير مُعدّ. أضف TELEGRAM_BOT_TOKEN و TELEGRAM_BOT_USERNAME في متغيرات البيئة.',
      },
      { status: 500 }
    );
  }

  // 5. Expire any previous pending_start sessions for this user
  await supabaseServer
    .from('otp_codes')
    .update({ status: 'expired', updated_at: new Date().toISOString() })
    .eq('user_id', p.id)
    .eq('status', 'pending_start');

  // 6. Generate VERIFY_TOKEN (32 random bytes, base64url)
  const verifyTokenBytes = randomBytes(VERIFY_TOKEN_BYTES);
  const verifyToken = verifyTokenBytes.toString('base64url');
  const verifyTokenSalt = randomBytes(16).toString('hex');
  const verifyTokenHash = scryptSync(verifyToken, verifyTokenSalt, 64).toString('hex');

  // 7. Insert verification session row
  const verifyExpiresAt = new Date(Date.now() + VERIFY_SESSION_MINUTES * 60 * 1000).toISOString();

  const { data: session, error: insertErr } = await supabaseServer
    .from('otp_codes')
    .insert({
      user_id: p.id,
      phone: phoneToUse,
      verify_token_hash: verifyTokenHash,
      verify_token_salt: verifyTokenSalt,
      verify_expires_at: verifyExpiresAt,
      status: 'pending_start',
      max_attempts: 5,
      used: false,
    })
    .select('id')
    .single();

  if (insertErr) {
    // Detect missing migration v74 (the most common cause of insert failures).
    const errMsg = insertErr.message || '';
    const isMissingColumn = /column.*does not exist/i.test(errMsg)
      || /verify_token_hash|verify_token_salt|verify_expires_at|status/i.test(errMsg);
    const isNotNullViolation = /null value in column.*code_hash/i.test(errMsg)
      || /not-null constraint/i.test(errMsg);

    // Log the full error server-side (NEVER expose to client).
    console.error('[initiate-telegram-verification] INSERT error:', insertErr);

    if (isMissingColumn) {
      return NextResponse.json(
        {
          success: false,
          error: '⚠️ migration v74 غير مُطبَّقة على قاعدة البيانات. الأعمدة verify_token_hash / verify_token_salt / verify_expires_at / status غير موجودة. شغّل supabase/migrations/v74_telegram_bot_verification.sql في Supabase SQL Editor.',
          migration_required: true,
        },
        { status: 500 }
      );
    }
    if (isNotNullViolation) {
      return NextResponse.json(
        {
          success: false,
          error: '⚠️ migration v74 غير مكتملة — قيد NOT NULL على code_hash لم يُرفع. أعد تشغيل v74_migration.sql كاملاً.',
          migration_required: true,
        },
        { status: 500 }
      );
    }

    return NextResponse.json(
      { success: false, error: 'فشل إنشاء جلسة التحقق. راجع سجل الخادم للتفاصيل.' },
      { status: 500 }
    );
  }

  // 8. Build deep link
  const botUsername = getBotUsername();
  const deepLink = `https://t.me/${botUsername}?start=${verifyToken}`;

  return NextResponse.json({
    success: true,
    session_id: (session as { id: string }).id,
    channel: 'telegram',
    deep_link: deepLink,
    bot_username: botUsername,
    verify_expires_at: verifyExpiresAt,
    message: 'افتح Telegram واضغط Start لإرسال رمز التحقق إليك.',
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
