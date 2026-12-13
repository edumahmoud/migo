import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { guardCatalogShare, PLATFORM_LOSS_ACK } from '@/lib/finance/fee-guard';
import { recordAuditEvent } from '@/lib/audit/record';

interface RouteContext { params: Promise<{ id: string }> }

/**
 * PATCH /api/admin/fee-catalog/[id]
 *   - Updates name, description, value, sort_order (NOT code — code is
 *     immutable after creation since order_fees snapshot it)
 *   - Cannot change fee_kind (a percentage fee can't become flat —
 *     create a new fee instead)
 *
 * DELETE /api/admin/fee-catalog/[id]
 *   - Hard-deletes the fee. Refuses if any order_fees reference it.
 *
 * Authorization: admin/superadmin only.
 */

const PatchSchema = z.object({
  name_ar: z.string().min(1).max(100).optional(),
  name_en: z.string().min(1).max(100).optional(),
  description: z.string().max(500).nullable().optional(),
  value: z.number().min(0).optional(),
  fixed_value: z.number().min(0).optional(),
  sort_order: z.number().int().min(0).optional(),
  charge_mode: z.enum(['on_top', 'deducted']).optional(),
  gateway_provider: z.string().regex(/^[a-z0-9_]{2,30}$/).nullable().optional(),
  teacher_share_percent: z.number().min(0).max(100).optional(),
  /** Only needed when the catalog has no platform_commission row to measure the share against. */
  commission_percent: z.number().min(0).max(100).optional(),
});

export async function PATCH(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id } = await ctx.params;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }

  const parsed = PatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: 'البيانات غير صالحة', details: parsed.error.issues },
      { status: 400 },
    );
  }

  // Validate value if provided
  if (parsed.data.value !== undefined) {
    // Look up the fee_kind
    const { data: existing } = await supabaseServer
      .from('fee_catalog')
      .select('fee_kind')
      .eq('id', id)
      .maybeSingle();
    if (!existing) {
      return NextResponse.json({ success: false, error: 'الرسوم غير موجودة' }, { status: 404 });
    }
    if ((existing as { fee_kind: string }).fee_kind === 'percentage' && parsed.data.value > 100) {
      return NextResponse.json(
        { success: false, error: 'قيمة النسبة يجب أن تكون بين 0 و 100' },
        { status: 400 },
      );
    }
  }

  const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (parsed.data.name_ar !== undefined) update.name_ar = parsed.data.name_ar;
  if (parsed.data.name_en !== undefined) update.name_en = parsed.data.name_en;
  if (parsed.data.description !== undefined) update.description = parsed.data.description;
  if (parsed.data.value !== undefined) update.value = parsed.data.value;
  if (parsed.data.fixed_value !== undefined) update.fixed_value = parsed.data.fixed_value;
  if (parsed.data.sort_order !== undefined) update.sort_order = parsed.data.sort_order;
  if (parsed.data.charge_mode !== undefined) update.charge_mode = parsed.data.charge_mode;
  if (parsed.data.gateway_provider !== undefined) update.gateway_provider = parsed.data.gateway_provider;
  if (parsed.data.teacher_share_percent !== undefined) update.teacher_share_percent = parsed.data.teacher_share_percent;

  // Same guard as the create path: the share is measured against the platform's general
  // commission, or against the commission sent with this save when there is none.
  if (parsed.data.teacher_share_percent !== undefined) {
    const { data: row } = await supabaseServer
      .from('fee_catalog').select('code, fee_kind, value, charge_mode').eq('id', id).maybeSingle();
    const current = row as { code: string; fee_kind: string; value: number; charge_mode: string | null } | null;
    const { data: general } = await supabaseServer
      .from('fee_catalog').select('value').eq('code', 'platform_commission').eq('is_active', true)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    const verdict = guardCatalogShare({
      teacherSharePercent: parsed.data.teacher_share_percent,
      generalCommissionPercent: (general as { value: number } | null)?.value ?? null,
      providedCommissionPercent: parsed.data.commission_percent ?? null,
      gatewayFeePercent: current?.fee_kind === 'percentage' ? Number(parsed.data.value ?? current.value) : 0,
    });
    if (!verdict.ok && verdict.reason === 'needs_commission') {
      return NextResponse.json({ success: false, code: 'needs_commission', error: verdict.message }, { status: 400 });
    }
    if (!verdict.ok && verdict.reason === 'platform_loses_money') {
      const ack = (body as Record<string, unknown>)[PLATFORM_LOSS_ACK] === true;
      if (!ack) {
        return NextResponse.json({
          success: false, code: 'platform_loses_money', error: verdict.assessment.message,
          assessment: verdict.assessment, needsAcknowledgement: true,
        }, { status: 409 });
      }
      await recordAuditEvent({
        request,
        category: 'finance',
        action: 'fee_catalog.platform_loss_acknowledged',
        severity: 'warning',
        actor: { id: auth.user.id, email: auth.user.email ?? null, role: auth.role ?? null },
        target: { type: 'fee_catalog', id, label: current?.code ?? null },
        after: { teacher_share_percent: parsed.data.teacher_share_percent, commission_used: verdict.commissionUsed },
        changedFields: ['teacher_share_percent'],
        reason: verdict.assessment.message,
        metadata: { assessment: verdict.assessment },
      });
    }
  }

  const { data, error } = await supabaseServer
    .from('fee_catalog')
    .update(update)
    .eq('id', id)
    .select()
    .maybeSingle();

  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
  if (!data) {
    return NextResponse.json({ success: false, error: 'الرسوم غير موجودة' }, { status: 404 });
  }

  return NextResponse.json({ success: true, data });
}

export async function DELETE(request: NextRequest, ctx: RouteContext) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id } = await ctx.params;

  // Check if any order_fees reference this fee_catalog_id
  const { count, error: countErr } = await supabaseServer
    .from('order_fees')
    .select('id', { count: 'exact', head: true })
    .eq('fee_catalog_id', id);
  if (countErr) {
    return NextResponse.json({ success: false, error: countErr.message }, { status: 500 });
  }
  if ((count ?? 0) > 0) {
    return NextResponse.json(
      {
        success: false,
        error: `لا يمكن حذف هذه الرسوم — تم تطبيقها على ${count} طلب. يمكنك تعطيلها بدلاً من ذلك.`,
      },
      { status: 400 },
    );
  }

  const { error } = await supabaseServer
    .from('fee_catalog')
    .delete()
    .eq('id', id);

  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as POST, apiNotFound as PUT, apiNotFound as HEAD, apiNotFound as OPTIONS };
