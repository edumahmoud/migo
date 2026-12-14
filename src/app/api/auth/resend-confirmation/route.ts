import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { authEmailStatusFor, describeAuthEmailError, type AuthEmailFailure, type AuthEmailStatus } from '@/lib/email/auth-email-errors';

/**
 * POST /api/auth/resend-confirmation
 *
 * Re-sends the signup confirmation email. The project sends through its own SMTP
 * (his Gmail), and Supabase refuses a second send to the same address inside a
 * short interval, so a resend can legitimately come back empty-handed: register
 * returns emailSent:false and the UI offers this button. Whatever Supabase
 * answers is passed back, including the seconds it asks us to wait.
 *
 * Never reveals whether the email exists: any failure returns
 * success:true with emailSent:false, and the UI tells the user to try
 * again later. Rate limited per IP (5/hour).
 */
export async function POST(request: NextRequest) {
  const err = (error: string, status: number) =>
    NextResponse.json({ success: false, error }, { status });

  try {
    const body = await request.json().catch(() => null);
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return err('صيغة البريد الإلكتروني غير صالحة', 400);
    }

    const rl = await checkRateLimitDistributed(request, {
      scope: 'resend-confirmation',
      maxRequests: 5,
      windowMs: 60 * 60 * 1000,
    });
    if (!rl.allowed) {
      return err('محاولات كثيرة. يرجى المحاولة بعد ساعة.', 429);
    }

    // Already-confirmed accounts: Supabase silently sends nothing for them,
    // which looks like a broken resend. Say so plainly instead (registration
    // already reveals a taken email with a 409, so this leaks nothing new).
    try {
      const { data: profile } = await supabaseServer
        .from('users')
        .select('id')
        .eq('email', email)
        .maybeSingle();
      if (profile?.id) {
        const { data: userData } = await supabaseServer.auth.admin.getUserById(profile.id);
        if (userData?.user?.email_confirmed_at) {
          return NextResponse.json({ success: true, alreadyConfirmed: true });
        }
      }
    } catch (e) {
      console.warn('[resend-confirmation] confirmed-check failed:', e instanceof Error ? e.message : e);
    }

    let emailStatus: AuthEmailStatus = 'failed';
    let failure: AuthEmailFailure | null = null;
    try {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (url && anon) {
        const anonClient = createClient(url, anon, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { error: resendErr } = await anonClient.auth.resend({ type: 'signup', email });
        emailStatus = authEmailStatusFor(resendErr);
        if (resendErr) {
          failure = describeAuthEmailError(resendErr);
          console.warn('[resend-confirmation] failed:', resendErr.message);
        }
      }
    } catch (e) {
      console.warn('[resend-confirmation] exception:', e instanceof Error ? e.message : e);
    }

    return NextResponse.json({
      success: true,
      emailSent: emailStatus !== 'failed',
      emailStatus,
      message: failure?.message ?? null,
      retryAfterSeconds: failure?.retryAfterSeconds ?? null,
      code: failure?.code ?? null,
    });
  } catch (e) {
    console.error('[resend-confirmation] unexpected error:', e instanceof Error ? e.message : e);
    return err('حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.', 500);
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
