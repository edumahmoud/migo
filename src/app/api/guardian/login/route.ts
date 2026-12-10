import { NextRequest } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import {
  guardianDummyHash,
  guardianJson,
  setGuardianSessionCookie,
  signGuardianSession,
  verifyGuardianPassword,
} from '@/lib/guardian-auth';

const MAX_FAILED = 8;
const LOCK_MINUTES = 15;
/** One message for every failure: never say whether the code exists. */
const FAIL = 'الرمز أو كلمة المرور غير صحيحة';

export async function POST(request: NextRequest) {
  let body: { code?: string; password?: string };
  try {
    body = await request.json();
  } catch {
    return guardianJson({ success: false, error: FAIL }, { status: 400 });
  }
  const code = (body.code ?? '').trim().toUpperCase();
  const password = body.password ?? '';
  if (!code || !password) return guardianJson({ success: false, error: FAIL }, { status: 400 });

  // 20 attempts / 10 minutes per IP, 8 / 10 minutes per code.
  const ipLimit = await checkRateLimitDistributed(request, { maxRequests: 20, windowMs: 10 * 60_000, scope: 'guardian-login-ip' });
  if (!ipLimit.allowed) return guardianJson({ success: false, error: 'محاولات كثيرة. يُرجى المحاولة بعد قليل.' }, { status: 429 });
  const codeLimit = await checkRateLimitDistributed(request, { userId: code, maxRequests: MAX_FAILED, windowMs: 10 * 60_000, scope: 'guardian-login-code' });
  if (!codeLimit.allowed) return guardianJson({ success: false, error: 'محاولات كثيرة. يُرجى المحاولة بعد قليل.' }, { status: 429 });

  const { data } = await supabaseServer
    .from('guardian_accounts')
    .select('id, login_code, password_hash, status, session_epoch, failed_attempts, locked_until, student_id, login_count')
    .eq('login_code', code)
    .maybeSingle();

  const row = data as {
    id: string; login_code: string; password_hash: string | null; status: string;
    session_epoch: number; failed_attempts: number; locked_until: string | null; student_id: string; login_count: number;
  } | null;

  if (!row || !row.password_hash) {
    // Same work as a real check, so response time does not reveal a valid code.
    await verifyGuardianPassword(password, await guardianDummyHash());
    return guardianJson({ success: false, error: FAIL }, { status: 401 });
  }
  if (row.status !== 'active') return guardianJson({ success: false, error: FAIL }, { status: 401 });
  if (row.locked_until && new Date(row.locked_until) > new Date()) {
    return guardianJson({ success: false, error: 'تم إيقاف الحساب مؤقتًا. يُرجى المحاولة بعد ١٥ دقيقة.' }, { status: 429 });
  }

  const ok = await verifyGuardianPassword(password, row.password_hash);
  if (!ok) {
    const attempts = row.failed_attempts + 1;
    await supabaseServer
      .from('guardian_accounts')
      .update({
        failed_attempts: attempts,
        locked_until: attempts >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : row.locked_until,
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id);
    return guardianJson({ success: false, error: FAIL }, { status: 401 });
  }

  await supabaseServer
    .from('guardian_accounts')
    .update({
      failed_attempts: 0,
      locked_until: null,
      last_login_at: new Date().toISOString(),
      login_count: (row.login_count ?? 0) + 1,
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id);

  const response = guardianJson({ success: true });
  setGuardianSessionCookie(response, signGuardianSession(row.id, row.session_epoch));
  return response;
}

export const runtime = 'nodejs';
