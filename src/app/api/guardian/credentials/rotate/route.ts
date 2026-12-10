import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { canManageGuardian, issueGuardianCredentials } from '@/lib/guardian-credentials';

/**
 * POST /api/guardian/credentials/rotate {studentId}
 * Issues the first login or replaces both code and password. Every open
 * guardian session dies with it.
 */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });

  let body: { studentId?: string; mode?: string };
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const studentId = body.studentId || auth.user.id;
  const mode = body.mode === 'initial' ? 'initial' : 'rotate';

  const { data: profile } = await supabaseServer
    .from('users')
    .select('id, role, email')
    .eq('id', auth.user.id)
    .maybeSingle();
  const actor = profile as { id: string; role: string; email: string | null } | null;
  if (!actor) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });

  if (!(await canManageGuardian(actor, studentId))) {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }

  const rl = await checkRateLimitDistributed(request, { userId: auth.user.id, maxRequests: 10, windowMs: 60 * 60_000, scope: 'guardian-rotate' });
  if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة. يُرجى المحاولة بعد قليل.' }, { status: 429 });

  const result = await issueGuardianCredentials({
    studentId,
    actorId: actor.id,
    actorEmail: actor.email,
    actorRole: actor.role,
    mode,
  });
  if (!result) return NextResponse.json({ success: false, error: 'تعذّر إصدار بيانات الدخول' }, { status: 500 });

  return NextResponse.json({ success: true, ...result });
}

export const runtime = 'nodejs';
