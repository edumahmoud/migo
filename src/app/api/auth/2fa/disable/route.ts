import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { invalidateTgCache } from '@/lib/mfa-server';

/** POST /api/auth/2fa/disable. Not exempt from the second-factor check: only a session that passed the code can turn it off. */
export async function POST(request: NextRequest) {
  const auth = await authenticateRequest(request);
  if (!auth.success) return NextResponse.json({ success: false, error: auth.error }, { status: auth.status });
  const { error } = await supabaseServer.from('user_tg_2fa').delete().eq('user_id', auth.user.id);
  if (error) return NextResponse.json({ success: false, error: 'تعذر الإيقاف' }, { status: 500 });
  await supabaseServer.from('tg_2fa_sessions').delete().eq('user_id', auth.user.id);
  invalidateTgCache(auth.user.id);
  return NextResponse.json({ success: true });
}
