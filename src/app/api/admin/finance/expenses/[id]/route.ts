import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { ExpenseSchema } from '@/lib/finance/expense-schema';

type Ctx = { params: Promise<{ id: string }> };
const IdSchema = z.string().uuid();

/** PATCH /api/admin/finance/expenses/[id] — edit an expense. */
export async function PATCH(request: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;
  if (!IdSchema.safeParse(id).success) return NextResponse.json({ success: false, error: 'معرّف غير صالح' }, { status: 400 });
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const parsed = ExpenseSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ success: false, error: 'البيانات غير صالحة' }, { status: 400 });
  const d = parsed.data;
  if (d.recurrence_end && d.recurrence_end < d.expense_date) {
    return NextResponse.json({ success: false, error: 'تاريخ نهاية التكرار قبل تاريخ البداية' }, { status: 400 });
  }
  const { data, error } = await supabaseServer
    .from('platform_expenses')
    .update({
      title: d.title, category: d.category, amount: d.amount, expense_date: d.expense_date,
      recurrence: d.recurrence, recurrence_end: d.recurrence === 'none' ? null : (d.recurrence_end ?? null),
      note: d.note ?? null, updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('id')
    .maybeSingle();
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ success: false, error: 'المصروف غير موجود' }, { status: 404 });
  return NextResponse.json({ success: true });
}

/** DELETE /api/admin/finance/expenses/[id] */
export async function DELETE(request: NextRequest, ctx: Ctx) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { id } = await ctx.params;
  if (!IdSchema.safeParse(id).success) return NextResponse.json({ success: false, error: 'معرّف غير صالح' }, { status: 400 });
  const { data, error } = await supabaseServer.from('platform_expenses').delete().eq('id', id).select('id').maybeSingle();
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  if (!data) return NextResponse.json({ success: false, error: 'المصروف غير موجود' }, { status: 404 });
  return NextResponse.json({ success: true });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as POST, apiNotFound as PUT, apiNotFound as HEAD, apiNotFound as OPTIONS };
