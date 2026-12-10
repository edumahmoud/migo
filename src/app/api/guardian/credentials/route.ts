import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { canManageGuardian, ensureGuardianForStudent } from '@/lib/guardian-credentials';

/**
 * GET /api/guardian/credentials?studentId=…
 *
 * The guardian card of one student. The code is not a secret and is always
 * returned; the password never is (only its hash is stored).
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });

  const studentId = request.nextUrl.searchParams.get('studentId') || auth.user.id;
  const { data: profile } = await supabaseServer
    .from('users')
    .select('id, role, email, name')
    .eq('id', auth.user.id)
    .maybeSingle();
  const actor = profile as { id: string; role: string; email: string | null; name: string | null } | null;
  if (!actor) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });

  if (!(await canManageGuardian({ id: actor.id, role: actor.role, email: actor.email }, studentId))) {
    return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 403 });
  }

  const guardianId = await ensureGuardianForStudent(studentId);
  if (!guardianId) return NextResponse.json({ success: false, error: 'تعذّر تحميل بيانات ولي الأمر' }, { status: 500 });

  const { data } = await supabaseServer
    .from('guardian_accounts')
    .select('login_code, status, credentials_issued_at, delivered_at, delivered_channel, last_login_at, login_count')
    .eq('id', guardianId)
    .maybeSingle();

  const row = data as {
    login_code: string; status: string; credentials_issued_at: string | null;
    delivered_at: string | null; delivered_channel: string | null;
    last_login_at: string | null; login_count: number;
  } | null;
  if (!row) return NextResponse.json({ success: false, error: 'تعذّر تحميل بيانات ولي الأمر' }, { status: 500 });

  return NextResponse.json({
    success: true,
    login_code: row.login_code,
    status: row.status,
    credentials_issued: !!row.credentials_issued_at,
    credentials_issued_at: row.credentials_issued_at,
    delivered_at: row.delivered_at,
    delivered_channel: row.delivered_channel,
    last_login_at: row.last_login_at,
    login_count: row.login_count,
  });
}

export const runtime = 'nodejs';
