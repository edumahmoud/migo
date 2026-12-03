import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import {
  computeGuardState,
  isValidGuardAction,
  buildGuardPatch,
  type SignupGuardRow,
} from '@/lib/signup-guard';

export const dynamic = 'force-dynamic';

/**
 * /api/admin/signup-guard — superadmin control over the global signup
 * circuit breaker (v219 signup_guard table).
 *
 * GET  → current lock state.
 * POST { action: 'lock' }    → engage the lock for 30 minutes (manual
 *                              response to an ongoing attack).
 * POST { action: 'unlock' }  → clear the lock immediately (e.g. a real
 *                              registration event tripped the breaker).
 *
 * The lock only blocks untrusted student signups; trusted server flows
 * (teacher/registration-agent created accounts) keep working while it is
 * engaged, and it expires on its own after 30 minutes.
 */

async function readGuard() {
  const { data, error } = await supabaseServer
    .from('signup_guard')
    .select('locked_until, lock_reason, updated_at')
    .eq('id', 1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return computeGuardState(data as SignupGuardRow | null);
}

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  try {
    return NextResponse.json({ success: true, ...(await readGuard()) });
  } catch (e) {
    return NextResponse.json(
      { success: false, error: 'تعذر قراءة حالة قفل التسجيل: ' + (e instanceof Error ? e.message : '') },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const body = await request.json().catch(() => null);
  const action = (body as { action?: unknown } | null)?.action;
  if (!isValidGuardAction(action)) {
    return NextResponse.json(
      { success: false, error: 'إجراء غير صالح. القيم المسموحة: lock أو unlock' },
      { status: 400 }
    );
  }

  const { error } = await supabaseServer
    .from('signup_guard')
    .update(buildGuardPatch(action))
    .eq('id', 1);
  if (error) {
    return NextResponse.json(
      { success: false, error: 'فشل تحديث قفل التسجيل: ' + error.message },
      { status: 500 }
    );
  }
  return NextResponse.json({ success: true, ...(await readGuard()) });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
