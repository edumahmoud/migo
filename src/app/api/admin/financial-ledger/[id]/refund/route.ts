import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { refundLedgerRow } from '@/lib/finance/refund-service';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/financial-ledger/[id]/refund
 * Refunds one course (one ledger row) in full. Nothing partial: see refund-service.
 * Payments with no Paymob transaction need { manual: true }.
 */
const BodySchema = z.object({
  manual: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
  revoke_access: z.boolean().optional(),
}).strict();

export async function POST(request: NextRequest, ctx: RouteContext) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);
  const { id } = await ctx.params;

  let raw: unknown = {};
  try { const t = await request.text(); raw = t ? JSON.parse(t) : {}; } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ success: false, error: 'البيانات غير صالحة' }, { status: 400 });

  const role = authResult.role === 'superadmin' ? 'superadmin' : 'admin';
  const out = await refundLedgerRow(id, {
    actor: { id: authResult.user.id, role },
    manual: parsed.data.manual, reason: parsed.data.reason, revokeAccess: parsed.data.revoke_access,
  });
  return NextResponse.json(out.body, { status: out.status });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
