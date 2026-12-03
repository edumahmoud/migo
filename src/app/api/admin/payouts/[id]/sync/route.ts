import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { syncPayoutStatus } from '@/lib/payment/payout-domain/service';

interface Ctx { params: Promise<{ id: string }> }

/** POST /api/admin/payouts/[id]/sync: ask the provider for the real status. */
export async function POST(request: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;
  try {
    const result = await syncPayoutStatus(id, auth.user.id);
    return NextResponse.json({ success: true, status: result.status, note: result.note ?? null });
  } catch (err) {
    return NextResponse.json({ success: false, error: err instanceof Error ? err.message : 'فشل تحديث الحالة' }, { status: 400 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
