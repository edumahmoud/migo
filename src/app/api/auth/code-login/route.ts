import { NextRequest, NextResponse } from 'next/server';
import { createHash } from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

/**
 * POST /api/auth/code-login  { code, password }
 *
 * Login with a student / teacher / agent code. The code is turned into an
 * account and the password is checked on the server, so the email and the name
 * never leave the server for someone who has not proved the password.
 * Every failure (unknown code, wrong password, too many tries on one code) gives
 * the same answer, so the endpoint cannot be used to find which codes or
 * accounts exist. On success it returns a one-time token the client trades for a
 * normal session, the same way fingerprint and Telegram login do.
 */
const FAIL_MSG = 'الكود أو كلمة المرور غير صحيحة';
const fail = () => NextResponse.json({ success: false, error: FAIL_MSG }, { status: 401 });

function normalizeLoginCode(raw: string): string {
  return raw
    .replace(/[٠-٩۰-۹]/g, (d) => {
      const c = d.charCodeAt(0);
      return String(c - (c >= 0x06f0 ? 0x06f0 : 0x0660));
    })
    .replace(/\s+/g, '')
    .toUpperCase();
}

export async function POST(request: NextRequest) {
  const tooMany = () => NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });

  const ip = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'code-login-ip' });
  if (!ip.allowed) return tooMany();

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const rawCode = typeof body.code === 'string' ? body.code : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const code = normalizeLoginCode(rawCode).slice(0, 40);
  if (!code || !password || password.length > 200 || !/^[A-Z0-9-]{1,40}$/.test(code)) return fail();

  // Per-code cap, counted for real and unknown codes alike (the key is a hash of the code).
  const perCode = await checkRateLimitDistributed(request, {
    userId: createHash('sha256').update(code).digest('hex').slice(0, 32),
    maxRequests: 8,
    windowMs: 10 * 60_000,
    scope: 'code-login-code',
  });
  if (!perCode.allowed) return fail();

  const { data: matches } = await supabaseServer
    .from('users')
    .select('id, email')
    .or(`student_code.eq.${code},teacher_code.eq.${code},registration_code.eq.${code}`)
    .limit(1);
  const user = matches?.[0];

  // Unknown code still pays for one password check so the response time looks the same.
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon) return NextResponse.json({ success: false, error: 'تعذر تسجيل الدخول' }, { status: 500 });
  const verifier = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error: pwError } = await verifier.auth.signInWithPassword({
    email: user?.email ? String(user.email) : 'no-such-user@code-login.invalid',
    password,
  });
  if (!user?.email || pwError) return fail();

  const { data: link, error } = await supabaseServer.auth.admin.generateLink({ type: 'magiclink', email: String(user.email) });
  const tokenHash = link?.properties?.hashed_token;
  if (error || !tokenHash) return NextResponse.json({ success: false, error: 'تعذر تسجيل الدخول' }, { status: 500 });
  return NextResponse.json({ success: true, email: user.email, tokenHash });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
