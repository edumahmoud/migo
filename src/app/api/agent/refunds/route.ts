import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAgent, authErrorResponse } from '@/lib/auth-helpers';
import { refundSelectedCourses } from '@/lib/finance/refund-batch';

const Body = z.object({
  ledger_ids: z.array(z.string().uuid()).min(1).max(25),
  manual: z.boolean().optional(),
  reason: z.string().trim().max(500).optional(),
}).strict();

/**
 * POST /api/agent/refunds — a registration agent refunds ticked courses of one purchase.
 * Scope: only courses of the teacher the agent works under. Each course is refunded in full.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAgent(request);
  if (!auth.success) return authErrorResponse(auth);
  let raw: unknown = {};
  try { raw = JSON.parse(await request.text() || '{}'); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const p = Body.safeParse(raw);
  if (!p.success) return NextResponse.json({ success: false, error: 'البيانات غير صالحة' }, { status: 400 });
  const out = await refundSelectedCourses({
    actor: { id: auth.user.id, role: 'agent', scopeTeacherId: auth.agent.teacher_id },
    ledgerIds: p.data.ledger_ids, manual: p.data.manual, reason: p.data.reason,
  });
  return NextResponse.json(out.body, { status: out.status });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
