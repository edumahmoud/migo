import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * GET /api/admin/guardians?q=…&limit=…
 * The admin's guardians tab: students with their guardian code, delivery
 * channel and last login. Never a password — there is none to read.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const q = (request.nextUrl.searchParams.get('q') ?? '').trim();
  const limit = Math.min(Number(request.nextUrl.searchParams.get('limit') ?? 50) || 50, 100);

  let studentQuery = supabaseServer
    .from('users')
    .select('id, name, email, student_code, role')
    .eq('role', 'student')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (q) {
    // Name, email or student code — one box for the admin.
    studentQuery = studentQuery.or(`name.ilike.%${q}%,email.ilike.%${q}%,student_code.ilike.%${q}%`);
  }

  const { data: students, error } = await studentQuery;
  if (error) return NextResponse.json({ success: false, error: 'تعذّر تحميل الطلاب' }, { status: 500 });

  const rows = (students ?? []) as Array<{ id: string; name: string | null; email: string | null; student_code: string | null }>;
  const ids = rows.map((r) => r.id);

  const guardians = new Map<string, {
    login_code: string; status: string; delivered_channel: string | null;
    last_login_at: string | null; login_count: number; credentials_issued_at: string | null;
  }>();

  if (ids.length > 0) {
    const { data: guardianRows } = await supabaseServer
      .from('guardian_accounts')
      .select('student_id, login_code, status, delivered_channel, last_login_at, login_count, credentials_issued_at')
      .in('student_id', ids);
    for (const g of (guardianRows ?? []) as Array<{
      student_id: string; login_code: string; status: string; delivered_channel: string | null;
      last_login_at: string | null; login_count: number; credentials_issued_at: string | null;
    }>) {
      guardians.set(g.student_id, g);
    }
  }

  return NextResponse.json({
    success: true,
    guardians: rows.map((s) => {
      const g = guardians.get(s.id);
      return {
        student_id: s.id,
        student_name: s.name,
        student_code: s.student_code,
        login_code: g?.login_code ?? null,
        status: g?.status ?? null,
        delivered_channel: g?.delivered_channel ?? null,
        credentials_issued: !!g?.credentials_issued_at,
        last_login_at: g?.last_login_at ?? null,
        login_count: g?.login_count ?? 0,
      };
    }),
  });
}

export const runtime = 'nodejs';
