import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

/**
 * POST /api/auth/resend-confirmation
 *
 * Re-sends the signup confirmation email. Needed because the built-in
 * Supabase SMTP caps at a few emails/hour, so the confirmation sent during
 * register can silently fail (register returns emailSent:false and the UI
 * offers this button).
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

    let emailSent = false;
    try {
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
      const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
      if (url && anon) {
        const anonClient = createClient(url, anon, {
          auth: { persistSession: false, autoRefreshToken: false },
        });
        const { error: resendErr } = await anonClient.auth.resend({ type: 'signup', email });
        emailSent = !resendErr;
        if (resendErr) console.warn('[resend-confirmation] failed:', resendErr.message);
      }
    } catch (e) {
      console.warn('[resend-confirmation] exception:', e instanceof Error ? e.message : e);
    }

    return NextResponse.json({ success: true, emailSent });
  } catch (e) {
    console.error('[resend-confirmation] unexpected error:', e instanceof Error ? e.message : e);
    return err('حدث خطأ غير متوقع. يرجى المحاولة مرة أخرى.', 500);
  }
}
