import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { buildAutoPayoutPreview, publicPreview } from '@/lib/payment/payout-domain/auto-payout-preview';
import { isAutoPayoutLive } from '@/lib/payment/payout-domain/adapters/paymob-payout-config';
import { supabaseServer } from '@/lib/supabase-server';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * GET /api/admin/teachers/[id]/payout-preview
 * Read-only. Tells the admin whether this settlement will go out
 * automatically, to whom (recipient name + masked method) and how much
 * (net of the platform commission). Never returns full account numbers.
 */
export async function GET(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id: teacherId } = await ctx.params;

  const { data: row } = await supabaseServer
    .from('users')
    .select('auto_payout_enabled')
    .eq('id', teacherId)
    .maybeSingle();
  const auto = (row as { auto_payout_enabled: boolean | null } | null)?.auto_payout_enabled === true && isAutoPayoutLive();
  if (!auto) {
    return NextResponse.json({ success: true, auto_payout: false });
  }
  const preview = await buildAutoPayoutPreview(teacherId);
  return NextResponse.json({ success: true, auto_payout: true, preview: publicPreview(preview) });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
