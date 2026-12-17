import { NextRequest, NextResponse } from 'next/server';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { decideUserDeletion } from '@/lib/auth/user-delete-guard';

// This API route handles admin user management
// It uses the Supabase service role key to bypass RLS

export async function GET(request: NextRequest) {
  const authResult = await requireCapability(request, 'users.read');
  if (!authResult.success) return authErrorResponse(authResult);

  // Fetch all users using service role
  const supabase = supabaseServer;

  const { data, error } = await supabase
    .from('users')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, data });
}

export async function DELETE(request: NextRequest) {
  const authResult = await requireCapability(request, 'users.delete');
  if (!authResult.success) return authErrorResponse(authResult);

  const { userId } = await request.json();
  const supabase = supabaseServer;

  if (!userId || typeof userId !== 'string') {
    return NextResponse.json({ success: false, error: 'معرّف المستخدم مطلوب' }, { status: 400 });
  }

  // v341: read the target's role and the superadmin count before touching anything.
  const { data: target, error: targetError } = await supabase
    .from('users')
    .select('id, role')
    .eq('id', userId)
    .maybeSingle();
  if (targetError) {
    return NextResponse.json({ success: false, error: targetError.message }, { status: 500 });
  }
  if (!target) {
    return NextResponse.json({ success: false, error: 'المستخدم غير موجود' }, { status: 404 });
  }

  let superadminCount = 0;
  if ((target as { role?: string }).role === 'superadmin') {
    const { count } = await supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'superadmin');
    superadminCount = count ?? 0;
  }

  const decision = decideUserDeletion({
    callerId: authResult.user.id,
    targetId: userId,
    targetRole: (target as { role?: string | null }).role ?? null,
    superadminCount,
  });
  if (!decision.ok) {
    return NextResponse.json({ success: false, error: decision.error }, { status: decision.status });
  }

  const { error } = await supabase.from('users').delete().eq('id', userId);
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as OPTIONS };
