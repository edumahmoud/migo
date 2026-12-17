// ============================================================
// POST /api/admin/bootstrap-superadmin
// ============================================================
// One-off, explicit promotion of an existing user to superadmin. Disabled
// unless SUPERADMIN_BOOTSTRAP_SECRET (>=32 chars) is set on the server, and
// refused once any superadmin exists. See src/lib/auth/bootstrap-superadmin.ts.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { bootstrapSuperadmin } from '@/lib/auth/bootstrap-superadmin';

export async function POST(request: NextRequest) {
  let email = '';
  try {
    const body = (await request.json()) as { email?: string };
    email = (body?.email ?? '').trim();
  } catch {
    return NextResponse.json({ success: false, error: 'invalid_body' }, { status: 400 });
  }

  const result = await bootstrapSuperadmin(
    {
      client: supabaseServer as never,
      secret: process.env.SUPERADMIN_BOOTSTRAP_SECRET,
      providedSecret: request.headers.get('x-bootstrap-secret'),
    },
    email
  );

  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: result.status });
  }
  return NextResponse.json({ success: true, user_id: result.userId, email: result.email });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
