import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { ExpenseSchema } from '@/lib/finance/expense-schema';

/** GET /api/admin/finance/expenses — all expenses, newest first. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { data, error } = await supabaseServer
    .from('platform_expenses')
    .select('id, title, category, amount, expense_date, recurrence, recurrence_end, note, created_at')
    .order('expense_date', { ascending: false })
    .limit(1000);
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, data });
}

/** POST /api/admin/finance/expenses — add an expense (audit-logged by a DB trigger). */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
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
    .insert({
      title: d.title, category: d.category, amount: d.amount, expense_date: d.expense_date,
      recurrence: d.recurrence, recurrence_end: d.recurrence === 'none' ? null : (d.recurrence_end ?? null),
      note: d.note ?? null, created_by: auth.user.id,
    })
    .select('id')
    .single();
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  return NextResponse.json({ success: true, data }, { status: 201 });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
