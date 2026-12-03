import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { invalidateTgCache } from '@/lib/mfa-server';

/** POST /api/auth/2fa/disable. Not exempt from the second-factor check: only a session that passed the code can turn it off. */
export async function POST(request: NextRequest) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 10, windowMs: 60 * 60_000, scope: 'auth-2fa-disable' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const { error } = await supabaseServer.from('user_tg_2fa').delete().eq('user_id', auth.user.id);
  if (error) return NextResponse.json({ success: false, error: 'تعذر الإيقاف' }, { status: 500 });
  invalidateTgCache(auth.user.id);
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
