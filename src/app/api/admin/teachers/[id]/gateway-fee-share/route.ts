import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';
import { assessFeeSetting, PLATFORM_LOSS_ACK } from '@/lib/finance/fee-guard';
import { recordAuditEvent } from '@/lib/audit/record';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * number: share (0-100%) of the gateway fee this teacher bears when the fee is deducted from the paid price.
 * null:   clears the teacher's own value, so the fee's default share applies.
 */
const BodySchema = z.object({
  gateway_fee_teacher_share: z.union([z.number().finite().min(0).max(100), z.null()]),
});

/**
 * PATCH /api/admin/teachers/[id]/gateway-fee-share
 *
 * Sets or clears the per-teacher share of the gateway fee. Only users.gateway_fee_teacher_share changes.
 * Existing financial_ledger rows are never touched: the split is calculated on the server when a
 * payment is activated, and past payments keep their recorded split.
 */
export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id: teacherId } = await ctx.params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'النسبة يجب أن تكون رقمًا من 0 إلى 100 أو فارغة' },
      { status: 400 },
    );
  }
  const value = parsed.data.gateway_fee_teacher_share === null
    ? null
    : Math.round(parsed.data.gateway_fee_teacher_share * 100) / 100;

  const { data: teacher } = await supabaseServer
    .from('users')
    .select('id, role, gateway_fee_teacher_share')
    .eq('id', teacherId)
    .maybeSingle();
  if (!teacher) {
    return NextResponse.json({ success: false, error: 'المعلم غير موجود' }, { status: 404 });
  }
  if ((teacher as { role: string }).role !== 'teacher') {
    return NextResponse.json({ success: false, error: 'المستخدم المحدد ليس معلم' }, { status: 400 });
  }
  const old = (teacher as { gateway_fee_teacher_share: number | string | null }).gateway_fee_teacher_share;
  const oldNum = old === null || old === undefined ? null : Number(old);
  if (oldNum === value) {
    return NextResponse.json({ success: true, gateway_fee_teacher_share: value, unchanged: true });
  }

  // The teacher's share decides how much of the gateway fee the platform carries, so a share that
  // leaves the platform paying to sell is refused unless this same request acknowledges it.
  if (value !== null) {
    const [commissionRow, catalog] = await Promise.all([
      supabaseServer.from('users').select('commission_rate').eq('id', teacherId).maybeSingle(),
      supabaseServer.from('fee_catalog').select('gateway_fee_percent')
        .eq('charge_mode', 'deducted').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    const assessment = assessFeeSetting({
      commissionPercent: (commissionRow.data as { commission_rate: number | null } | null)?.commission_rate ?? 0,
      gatewayFeeShareTeacherPercent: value,
      gatewayFeePercent: (catalog.data as { gateway_fee_percent: number | null } | null)?.gateway_fee_percent ?? 0,
    });
    const ack = (body as Record<string, unknown>)[PLATFORM_LOSS_ACK] === true;
    if (!assessment.ok && !ack) {
      return NextResponse.json({
        success: false,
        code: 'platform_loses_money',
        error: assessment.message,
        assessment,
        needsAcknowledgement: true,
      }, { status: 409 });
    }
    if (!assessment.ok && ack) {
      await recordAuditEvent({
        request,
        category: 'finance',
        action: 'gateway_fee_share.platform_loss_acknowledged',
        severity: 'warning',
        actor: { id: auth.user.id, email: auth.user.email ?? null, role: auth.role ?? null },
        target: { type: 'user', id: teacherId },
        before: { gateway_fee_teacher_share: oldNum },
        after: { gateway_fee_teacher_share: value },
        changedFields: ['gateway_fee_teacher_share'],
        reason: assessment.message,
        metadata: { assessment },
      });
    }
  }

  const { error } = await supabaseServer
    .from('users')
    .update({ gateway_fee_teacher_share: value, updated_at: new Date().toISOString() })
    .eq('id', teacherId);
  if (error) {
    logPaymentEvent({
      level: 'error', operation: 'gatewayManagement', success: false,
      message: `Admin ${auth.user.id} FAILED to set gateway_fee_teacher_share for teacher ${teacherId}: ${error.message}`,
    });
    return NextResponse.json({ success: false, error: 'فشل التحديث' }, { status: 500 });
  }
  logPaymentEvent({
    level: 'info', operation: 'gatewayManagement', success: true,
    message: `Admin ${auth.user.id} set gateway_fee_teacher_share=${value} for teacher ${teacherId} (was ${oldNum}). Applies to new payments only.`,
  });
  return NextResponse.json({ success: true, gateway_fee_teacher_share: value });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as POST, apiNotFound as PUT, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
