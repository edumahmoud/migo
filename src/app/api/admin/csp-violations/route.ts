import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

// GET: CSP report-only violations (de-duplicated), most frequent first. Used to decide when enforcement is safe.
export async function GET(request: NextRequest) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);
  const { data, error } = await supabaseServer
    .from('csp_violations')
    .select('directive, blocked, doc_path, hits, first_seen, last_seen')
    .order('hits', { ascending: false })
    .limit(200);
  if (error) return NextResponse.json({ success: false, error: 'تعذر التحميل' }, { status: 500 });
  return NextResponse.json({ success: true, violations: data || [] });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
