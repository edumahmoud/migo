import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import type { PlanPriceRow } from '@/lib/pricing/course-price';

/**
 * GET /api/subjects/pricing?ids=<uuid>,<uuid>
 *
 * Every plan row of the listed courses, active and inactive, so a course card
 * can price a course the way checkout does.
 *
 * The client cannot read this itself: the RLS policy on
 * subject_subscription_plans only exposes active rows to a signed-in user, so
 * a switched-off plan is invisible there — and a course whose only plan is
 * switched off would look like a course with no plans at all, which is exactly
 * the "free" reading this endpoint exists to prevent.
 *
 * Prices are public (the same numbers the public plans endpoint returns), so
 * this needs no auth. It returns nothing but the plan rows.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest) {
  const raw = request.nextUrl.searchParams.get('ids') ?? '';
  const ids = [...new Set(raw.split(',').map((s) => s.trim()).filter((s) => UUID_RE.test(s)))].slice(0, 200);

  if (ids.length === 0) {
    return NextResponse.json({ success: true, data: {} });
  }

  const { data, error } = await supabaseServer
    .from('subject_subscription_plans')
    .select('id, subject_id, price, is_active, is_default, period_type, duration_days, period_label, sort_order')
    .in('subject_id', ids)
    .order('sort_order', { ascending: true });

  if (error) {
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }

  const bySubject: Record<string, PlanPriceRow[]> = {};
  for (const row of (data ?? []) as Array<PlanPriceRow & { subject_id: string }>) {
    const list = bySubject[row.subject_id] ?? [];
    list.push({
      id: row.id,
      price: row.price,
      is_active: row.is_active,
      period_type: row.period_type ?? null,
      duration_days: row.duration_days ?? null,
      period_label: row.period_label ?? null,
    });
    bySubject[row.subject_id] = list;
  }

  return NextResponse.json({ success: true, data: bySubject });
}
