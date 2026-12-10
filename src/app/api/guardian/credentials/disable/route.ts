import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { canManageGuardian, setGuardianStatus } from '@/lib/guardian-credentials';

/** POST /api/guardian/credentials/disable {studentId, status:'active'|'disabled'} */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });

  let body: { studentId?: string; status?: string };
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const studentId = body.studentId || auth.user.id;
  const status = body.status === 'active' ? 'active' : 'disabled';

  const { data: profile } = await supabaseServer
    .from('users')
    .select('id, role, email')
    .eq('id', auth.user.id)
    .maybeSingle();
  const actor = profile as { id: string; role: string; email: string | null } | null;
  if (!actor) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  // The student cannot disable their own guardian account; only a teacher or admin can.
  if (actor.role === 'student') return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  if (!(await canManageGuardian(actor, studentId))) {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }

  const ok = await setGuardianStatus({ studentId, status, actorId: actor.id, actorEmail: actor.email, actorRole: actor.role });
  if (!ok) return NextResponse.json({ success: false, error: 'تعذّر تحديث الحساب' }, { status: 500 });
  return NextResponse.json({ success: true, status });
}

export const runtime = 'nodejs';
