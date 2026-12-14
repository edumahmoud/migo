import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { authEmailStatusFor, describeAuthEmailError, type AuthEmailFailure, type AuthEmailStatus } from '@/lib/email/auth-email-errors';
import { raiseOpsAlert } from '@/lib/ops-alert';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/register
 *
 * The ONLY way to create a self-registered account. The Supabase Auth
 * public signup endpoint is disabled in the dashboard, so the client
 * (register form) calls this endpoint instead of supabase.auth.signUp.
 *
 * Protections (defense in depth, see v219):
 *  - per-IP rate limit: 10 signups per hour (shared Postgres counter)
 *  - disposable / test email domain blocklist
 *  - phone number required, one account per phone number
 *  - global circuit breaker: while signup_guard is locked (engaged by
 *    the signup_burst_watch trigger at >= 15 signups / 10 min) every
 *    registration is refused and the superadmin gets an ops alert
 *  - the created account always lands in 'pending_verification' (v218/
 *    v219 handle_new_user) and must verify its phone over Telegram
 *    before requireEligibleStudent lets it buy or enroll
 *
 * Never throws outward; safe Arabic messages only.
 */

// Disposable / throwaway providers and RFC 2606 reserved test domains.
const BLOCKED_EMAIL_DOMAINS = new Set([
  'mailinator.com', 'mailinator.net', 'yopmail.com', 'guerrillamail.com',
  'guerrillamail.net', 'guerrillamail.org', 'tempmail.com', 'temp-mail.org',
  'temp-mail.io', '10minutemail.com', '10minutemail.net', 'throwawaymail.com',
  'fakeinbox.com', 'sharklasers.com', 'getnada.com', 'maildrop.cc',
  'dispostable.com', 'trashmail.com', 'trashmail.net', 'mohmal.com',
  'example.com', 'example.net', 'example.org', 'test.com',
]);
const BLOCKED_EMAIL_TLDS = ['.test', '.example', '.invalid', '.localhost'];

function sanitize(input: unknown): string {
  return typeof input === 'string' ? input.trim().replace(/[<>]/g, '') : '';
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function isValidPhone(phone: string): boolean {
  return /^\+?[0-9][0-9\s-]{6,18}$/.test(phone);
}

function err(message: string, status: number) {
  return NextResponse.json({ success: false, error: message }, { status });
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return err('طلب غير صالح', 400);
    }

    const email = sanitize((body as Record<string, unknown>).email).toLowerCase();
    const name = sanitize((body as Record<string, unknown>).name);
    const password = (body as Record<string, unknown>).password;
    const phone = sanitize((body as Record<string, unknown>).phone).replace(/[\s-]/g, '');

    if (!isValidEmail(email)) {
      return err('صيغة البريد الإلكتروني غير صالحة', 400);
    }
    if (!name || name.length > 100) {
      return err('يرجى إدخال اسم صالح (1-100 حرف)', 400);
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      return err('يجب أن تكون كلمة المرور 6 أحرف على الأقل', 400);
    }
    if (!isValidPhone(phone)) {
      return err('يرجى إدخال رقم هاتف صالح', 400);
    }

    // Disposable / test email domains are never accepted.
    const domain = email.split('@')[1] || '';
    if (
      BLOCKED_EMAIL_DOMAINS.has(domain) ||
      BLOCKED_EMAIL_TLDS.some((tld) => domain.endsWith(tld))
    ) {
      return err('هذا البريد الإلكتروني غير مدعوم. يرجى استخدام بريد إلكتروني حقيقي.', 400);
    }

    // Per-IP rate limit: 10 signups per hour. Tolerates a classroom on one
    // school/NAT IP while still capping scripted mass creation (the global
    // circuit breaker below trips far earlier for a real burst).
    const rl = await checkRateLimitDistributed(request, {
      scope: 'register',
      maxRequests: 10,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return err('محاولات تسجيل كثيرة من هذا الجهاز. يرجى المحاولة بعد ساعة.', 429);
    }

    // Global circuit breaker (engaged by the signup_burst_watch trigger).
    try {
      const { data: guard } = await supabaseServer
        .from('signup_guard')
        .select('locked_until')
        .eq('id', 1)
        .maybeSingle();
      const lockedUntil = guard?.locked_until ? new Date(guard.locked_until as string) : null;
      if (lockedUntil && lockedUntil.getTime() > Date.now()) {
        await raiseOpsAlert(
          'security',
          'signup_locked_attempt',
          'هناك محاولة تسجيل حسابات بطريقة غير شرعية. رفض النظام المحاولة تلقائياً لأن قفل التسجيل المؤقت فعّال. لا حاجة لأي إجراء منك.'
        );
        return err('التسجيل متوقف مؤقتاً لأسباب أمنية. يرجى المحاولة لاحقاً.', 503);
      }
    } catch {
      // signup_guard may not exist before v219 is applied: fail open,
      // the per-IP limit and trigger still protect.
    }

    // v223: one account per email — checked first so the user gets the
    // message that matches what they entered.
    const { count: emailCount } = await supabaseServer
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('email', email);
    if ((emailCount ?? 0) >= 1) {
      return err('هذا البريد الإلكتروني مسجل بالفعل بحساب آخر. يرجى تسجيل الدخول.', 409);
    }

    // One account per phone number (v222; was: at most 2).
    const { count: phoneCount } = await supabaseServer
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('phone', phone);
    if ((phoneCount ?? 0) >= 1) {
      return err('لا يمكن التسجيل بهذا الرقم: رقم الهاتف مستخدم بالفعل بحساب آخر.', 409);
    }

    // Create the account server-side. email_confirm:false + the dashboard
    // "Confirm email" setting means the user must confirm via the email we
    // send below before logging in; handle_new_user (v218/v219) sets
    // account_status='pending_verification'.
    let { data: created, error: createErr } = await supabaseServer.auth.admin.createUser({
      email,
      password,
      email_confirm: false,
      user_metadata: {
        name,
        role: 'student',
        self_registered: true,
        phone,
      },
    });

    // An auth identity can outlive its profile: a delete that removed the profile
    // but not the login leaves the address permanently "already registered", and a
    // signup for it never creates anything. When the address has a login but no
    // profile, that login is the leftover — clear it and try once more.
    if (createErr) {
      const already = /already|registered|exists/.test((createErr.message || '').toLowerCase());
      if (already) {
        try {
          const { data: profile } = await supabaseServer
            .from('users')
            .select('id')
            .eq('email', email)
            .maybeSingle();
          if (!profile) {
            const { data: listed } = await supabaseServer.auth.admin.listUsers({ page: 1, perPage: 200 });
            const orphan = (listed?.users ?? []).find(
              (u) => (u.email ?? '').toLowerCase() === email,
            );
            if (orphan) {
              const { error: dropErr } = await supabaseServer.auth.admin.deleteUser(orphan.id);
              if (!dropErr) {
                const retry = await supabaseServer.auth.admin.createUser({
                  email,
                  password,
                  email_confirm: false,
                  user_metadata: { name, role: 'student', self_registered: true, phone },
                });
                if (retry.data?.user) {
                  created = retry.data;
                  createErr = null;
                }
              }
            }
          }
        } catch (orphanErr) {
          console.warn('[register] orphan auth cleanup failed:', orphanErr instanceof Error ? orphanErr.message : orphanErr);
        }
      }
    }

    if (createErr || !created?.user) {
      const msg = (createErr?.message || '').toLowerCase();
      // v222 DB gate (fires for direct Auth API signups or races past the
      // route's own phone check) — must be matched before 'already'.
      if (msg.includes('phone_already_in_use')) {
        return err('لا يمكن التسجيل بهذا الرقم: رقم الهاتف مستخدم بالفعل بحساب آخر.', 409);
      }
      if (msg.includes('already') || msg.includes('registered') || msg.includes('exists')) {
        return err('هذا البريد الإلكتروني مسجل بالفعل. يرجى تسجيل الدخول.', 409);
      }
      if (msg.includes('signup_temporarily_locked')) {
        return err('التسجيل متوقف مؤقتاً لأسباب أمنية. يرجى المحاولة لاحقاً.', 503);
      }
      if (msg.includes('password')) {
        return err('كلمة المرور ضعيفة، يرجى اختيار كلمة مرور أقوى', 400);
      }
      console.error('[register] createUser failed:', createErr?.message);
      return err('فشل في إنشاء الحساب. يرجى المحاولة مرة أخرى.', 500);
    }

    // Send the confirmation email through the public resend endpoint
    // (works with public signup disabled; the user must confirm before
    // logging in because "Confirm email" is ON).
    let emailFailure: AuthEmailFailure | null = null;
    let emailStatus: AuthEmailStatus = 'failed';
    try {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (url && anon) {
        const anonClient = createClient(url, anon, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { error: resendErr } = await anonClient.auth.resend({ type: 'signup', email });
        // A per-address interval means a confirmation for this address already went out,
        // so the person is told to look in their inbox, not that nothing was sent.
        emailStatus = authEmailStatusFor(resendErr);
        if (resendErr) {
          emailFailure = describeAuthEmailError(resendErr);
          console.warn('[register] confirmation resend failed:', resendErr.message);
        }
      }
    } catch (e) {
      console.warn('[register] confirmation resend exception:', e instanceof Error ? e.message : e);
    }

    return NextResponse.json({
      success: true,
      needsConfirmation: true,
      // emailSent stays true whenever an email is in the inbox: 'sent' is this call's own
      // send, 'already_sent' is the one Supabase sent moments before and is now refusing to
      // duplicate. Only 'failed' means the person has nothing to look for.
      emailSent: emailStatus !== 'failed',
      emailStatus,
      emailMessage: emailFailure?.message ?? null,
      retryAfterSeconds: emailFailure?.retryAfterSeconds ?? null,
    });
  } catch (e) {
    console.error('[register] unexpected error:', e instanceof Error ? e.message : e);
    return err('حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.', 500);
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
