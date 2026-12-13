import { NextRequest, NextResponse } from 'next/server';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { executeApprovedRefundRequest } from '@/lib/finance/refund-request-execute';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * POST /api/admin/refund-requests/[id]/refund — the second, explicit step behind
 * an approved request: run the actual refund (Paymob, or manual bookkeeping) and
 * close the request as refunded. Same logic as the ledger refund screen.
 */
export async function POST(request: NextRequest, ctx: RouteContext) {
  const auth = await requireCapability(request, 'refunds.execute');
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;

  let body: unknown = {};
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const manual = (body as { manual?: unknown }).manual === true;
  const reasonRaw = (body as { reason?: unknown }).reason;
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim().slice(0, 500) : undefined;

  const out = await executeApprovedRefundRequest({
    requestId: id,
    actor: { id: auth.user.id, role: auth.role === 'superadmin' ? 'superadmin' : 'admin' },
    manual,
    reason,
  });

  // Executing a refund moves money: one entry, whoever ran it.
  await recordAuditEvent({
    request,
    category: 'finance',
    action: out.status >= 200 && out.status < 300 ? 'refund_request.executed' : 'refund_request.execute_failed',
    outcome: out.status >= 200 && out.status < 300 ? 'success' : 'failure',
    severity: out.status >= 200 && out.status < 300 ? 'notice' : 'warning',
    actor: { id: auth.user.id, email: auth.user.email ?? null, role: auth.role ?? null },
    target: { type: 'refund_request', id },
    after: out.body,
    reason: reason ?? null,
    metadata: { manual },
  });

  return NextResponse.json(out.body, { status: out.status });
}

import { apiNotFound } from '@/lib/api-not-found';
import { recordAuditEvent } from '@/lib/audit/record';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
