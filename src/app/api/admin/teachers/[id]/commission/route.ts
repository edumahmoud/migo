import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { logPaymentEvent } from '@/lib/payment/logger';
import { assessFeeSetting, PLATFORM_LOSS_ACK } from '@/lib/finance/fee-guard';

interface RouteContext { params: Promise<{ id: string }> }

const BodySchema = z.object({
  /**
   * New platform commission rate for this teacher.
   *   number  → explicit per-teacher override (0-100, 2 decimals)
   *   null    → clears the override → teacher falls back to the global
   *             active commission_rates row
   *
   * Validation:
   *   - Must be a finite number OR null
   *   - Number must satisfy 0 <= value <= 100
   *   - Up to 2 decimal places (enforced by NUMERIC(5,2) in DB)
   *
   * HISTORICAL SAFETY (CRITICAL — do not remove this comment):
   *   The patch updates ONLY users.commission_rate. It does NOT
   *   touch financial_ledger or order_fees. Each ledger row already
   *   has its own commission_rate SNAPSHOT taken at payment time
   *   (v78/v85/v111/v112). Past transactions keep their original
   *   rate FOREVER — only NEW transactions created after the change
   *   use the new rate.
   *
   * v112: the field name is `commission_rate` (NOT
   * `commission_percentage`). The name `commission_percentage` is
   * FORBIDDEN in any application code, test, or migration.
   */
  commission_rate: z.union([
    z.number().finite().min(0).max(100),
    z.null(),
  ]),
});

/**
 * PATCH /api/admin/teachers/[id]/commission
 *
 * Sets (or clears) the per-teacher platform commission rate.
 *
 * Body: { commission_rate: number | null }
 *   - number (0-100): explicit per-teacher override. Future orders
 *     created for this teacher snapshot this rate into order_fees
 *     at checkout (v88 model), and the legacy
 *     financial_ledger.commission_rate column also snapshots it at
 *     payment time.
 *   - null: clears the override. Future orders fall back to the
 *     global active commission_rates row (or, more precisely, to
 *     the active fee_catalog.platform_commission fee).
 *
 * Authorization: admin or superadmin only (requireAdmin).
 *
 * HISTORICAL SAFETY:
 *   - This endpoint updates ONLY users.commission_rate.
 *   - It does NOT recalculate, modify, or delete any existing
 *     financial_ledger row, order_fees row, or order row.
 *   - Each ledger row keeps its snapshot commission_rate forever.
 *   - Each order_fees row keeps its snapshot calculated_amount
 *     forever.
 *   - The new rate applies only to NEW orders created AFTER this
 *     PATCH returns successfully.
 *
 * Response: {
 *   success: true,
 *   teacher_id: string,
 *   teacher_name: string | null,
 *   commission_rate: number | null,
 *   effective_rate: number,                 // resolved rate (per-teacher or global fallback)
 *   source: 'per_teacher' | 'global' | 'default_zero' | 'unchanged',
 *   historical_note: string,                // safety reminder
 *   updated_at: string,
 * }
 */
export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const adminId = auth.user.id;
  const { id: teacherId } = await ctx.params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json(
      { success: false, error: 'صيغة JSON غير صالحة' },
      { status: 400 },
    );
  }

  const parsed = BodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: 'commission_rate مطلوب (رقم بين 0 و100 أو null)',
        details: parsed.error.issues,
      },
      { status: 400 },
    );
  }

  const newValue = parsed.data.commission_rate;
  // Round to 2 decimals (NUMERIC(5,2) precision). Avoid 5.555 → DB error.
  const roundedValue = newValue === null
    ? null
    : Math.round(newValue * 100) / 100;

  // 1. Verify the target is a teacher.
  const { data: teacher, error: tErr } = await supabaseServer
    .from('users')
    .select('id, role, name, commission_rate')
    .eq('id', teacherId)
    .maybeSingle();
  if (tErr || !teacher) {
    return NextResponse.json(
      { success: false, error: 'المعلم غير موجود' },
      { status: 404 },
    );
  }
  if ((teacher as { role: string }).role !== 'teacher') {
    return NextResponse.json(
      { success: false, error: 'المستخدم المحدد ليس معلم' },
      { status: 400 },
    );
  }

  const oldValue = (teacher as { commission_rate: number | null }).commission_rate;
  const nowIso = new Date().toISOString();

  // A commission that leaves the platform paying to sell is refused here, not only in the form.
  // The same request may carry an explicit acknowledgement, and every accepted override is
  // recorded with the numbers that triggered it.
  const ack = (body as { [PLATFORM_LOSS_ACK]?: unknown })[PLATFORM_LOSS_ACK] === true;
  // Zero is a decision, not a mistake: the platform can choose to take nothing on a teacher's
  // sales. It used to be refused as a loss-making setting, so the admin could not save the number
  // he meant. It is still recorded, so the choice is visible in the audit trail.
  const isExplicitZero = roundedValue === 0;
  if (roundedValue !== null && !isExplicitZero) {
    const [teacherShare, catalog] = await Promise.all([
      supabaseServer.from('users').select('gateway_fee_teacher_share').eq('id', teacherId).maybeSingle(),
      supabaseServer.from('fee_catalog').select('teacher_share_percent, gateway_fee_percent')
        .eq('charge_mode', 'deducted').order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    const teacherFeeShare = (teacherShare.data as { gateway_fee_teacher_share: number | null } | null)?.gateway_fee_teacher_share ?? null;
    const catalogRow = catalog.data as { teacher_share_percent: number | null; gateway_fee_percent: number | null } | null;
    const assessment = assessFeeSetting({
      commissionPercent: roundedValue,
      gatewayFeeShareTeacherPercent: teacherFeeShare ?? catalogRow?.teacher_share_percent ?? 0,
      gatewayFeePercent: catalogRow?.gateway_fee_percent ?? 0,
    });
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
        action: 'commission.platform_loss_acknowledged',
        severity: 'warning',
        actor: { id: auth.user.id, email: auth.user.email ?? null, role: auth.role ?? null },
        target: { type: 'user', id: teacherId, label: (teacher as { name: string | null }).name },
        before: { commission_rate: oldValue },
        after: { commission_rate: roundedValue },
        changedFields: ['commission_rate'],
        reason: assessment.message,
        metadata: { assessment },
      });
    }
  }

  if (isExplicitZero && oldValue !== 0) {
    await recordAuditEvent({
      request,
      category: 'finance',
      action: 'commission.set_to_zero',
      severity: 'info',
      actor: { id: auth.user.id, email: auth.user.email ?? null, role: auth.role ?? null },
      target: { type: 'user', id: teacherId, label: (teacher as { name: string | null }).name },
      before: { commission_rate: oldValue },
      after: { commission_rate: 0 },
      changedFields: ['commission_rate'],
      reason: 'صفر عمولة: اختيار صريح من الإدارة، مش إعداد ناقص',
    });
  }

  // 2. Defense-in-depth: if the new value equals the old value, no-op
  //    (avoids a misleading "updated" toast). Still returns the
  //    effective rate so the UI can display the resolved rate.
  if (oldValue === roundedValue || (oldValue === null && roundedValue === null)) {
    return NextResponse.json({
      success: true,
      teacher_id: teacherId,
      teacher_name: (teacher as { name: string | null }).name,
      commission_rate: oldValue,
      effective_rate: oldValue ?? 0, // best-effort — full resolution below
      source: 'unchanged',
      historical_note: 'لم يتم تغيير النسبة — القيمة الجديدة مطابقة للقيمة الحالية. أي معاملة مالية سابقة تحتفظ بسعرها المسجّل وقت الدفع.',
      updated_at: nowIso,
    });
  }

  // 3. Update ONLY the users.commission_rate column.
  //    financial_ledger + order_fees + orders are NEVER touched by
  //    this update — historical snapshots are preserved forever.
  const { error: updateErr } = await supabaseServer
    .from('users')
    .update({
      commission_rate: roundedValue,
      updated_at: nowIso,
    })
    .eq('id', teacherId);

  if (updateErr) {
    logPaymentEvent({
      level: 'error',
      operation: 'gatewayManagement',
      success: false,
      message: `Admin ${adminId} FAILED to set commission_rate=${roundedValue} for teacher ${teacherId}: ${updateErr.message}`,
    });
    return NextResponse.json(
      { success: false, error: `فشل التحديث: ${updateErr.message}` },
      { status: 500 },
    );
  }

  // 4. Resolve the effective rate (for the response). We duplicate the
  //    3-step resolution inline to keep this endpoint thin and avoid
  //    a circular import in tests.
  let effectiveRate: number = roundedValue ?? 0;
  let source: 'per_teacher' | 'global' | 'default_zero' = 'per_teacher';
  if (roundedValue === null) {
    const { data: commissionRow } = await supabaseServer
      .from('commission_rates')
      .select('rate_percentage')
      .eq('is_active', true)
      .order('effective_from', { ascending: false })
      .limit(1)
      .maybeSingle();
    const globalRate = (commissionRow as { rate_percentage: number } | null)?.rate_percentage;
    if (globalRate !== null && globalRate !== undefined) {
      effectiveRate = globalRate;
      source = 'global';
    } else {
      effectiveRate = 0;
      source = 'default_zero';
    }
  }

  logPaymentEvent({
    level: 'info',
    operation: 'gatewayManagement',
    success: true,
    message: `Admin ${adminId} set commission_rate=${roundedValue} for teacher ${teacherId} (was ${oldValue}). New orders will use the new rate; existing financial_ledger + order_fees rows are unchanged.`,
  });

  return NextResponse.json({
    success: true,
    teacher_id: teacherId,
    teacher_name: (teacher as { name: string | null }).name,
    commission_rate: roundedValue,
    effective_rate: effectiveRate,
    source,
    historical_note: 'تم تحديث النسبة للمعلم. القيمة الجديدة تنطبق فقط على الطلبات الجديدة بعد الآن. المعاملات السابقة + لقطات order_fees محفوظة بسعرها الأصلي المسجّل وقت الدفع — لا يتم إعادة حسابها أو تعديلها.',
    updated_at: nowIso,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
import { recordAuditEvent } from '@/lib/audit/record';
export { apiNotFound as GET, apiNotFound as POST, apiNotFound as PUT, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };
