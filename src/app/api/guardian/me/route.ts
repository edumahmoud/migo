import { NextRequest } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { guardianJson, requireGuardian } from '@/lib/guardian-auth';

/** Who this session belongs to. The student name is all the page needs. */
export async function GET(request: NextRequest) {
  const guardian = await requireGuardian(request);
  if (!guardian) return guardianJson({ authenticated: false }, { status: 401 });
  const { data } = await supabaseServer
    .from('users')
    .select('name')
    .eq('id', guardian.student_id)
    .maybeSingle();
  return guardianJson({
    authenticated: true,
    student_name: (data as { name: string | null } | null)?.name ?? '',
  });
}

export const runtime = 'nodejs';
