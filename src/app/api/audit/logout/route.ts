import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { describeRequestDevice } from '@/lib/audit-context';

// Records a logout. The caller must still hold a valid session (the client sends its token just before signing out).
export async function POST(request: NextRequest) {
  const authResult = await authenticateRequest(request);
  if (!authResult.success) return authErrorResponse(authResult);
  try {
    const d = describeRequestDevice(request);
    const user = authResult.user;
    const wrote = await recordAuditEvent({
      request,
      category: 'auth',
      action: 'auth.logout',
      outcome: 'success',
      severity: 'info',
      actor: { id: user.id, email: user.email ?? null },
      target: { type: 'user', id: user.id, label: user.email ?? null },
    });
    const error = wrote ? null : { message: 'audit write failed' };
    if (error) console.error('[audit] logout insert failed:', error.message);
    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('[audit] logout error:', e);
    return NextResponse.json({ success: true });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { recordAuditEvent } from '@/lib/audit/record';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
