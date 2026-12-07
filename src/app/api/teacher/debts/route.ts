import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { getOpenDebitBreakdown, fromCents } from '@/lib/finance/teacher-debits';

/**
 * What the teacher owes, and why.
 *
 * Read-only. The rows are the same `teacher_debits` rows the payout layer
 * deducts and the statement subtracts from payable, so the card cannot disagree
 * with either. The teacher_id comes from the session, never from the client.
 */
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  const teacherId = auth.user.id;

  const breakdown = await getOpenDebitBreakdown(teacherId);
  if (breakdown.totalCents === 0) {
    return NextResponse.json({ success: true, total: 0, feeTotal: 0, refundTotal: 0, items: [] });
  }

  const refundIds = Array.from(
    new Set(breakdown.rows.map((r) => r.refundId).filter((id): id is string => Boolean(id)))
  );
  const refundInfo = new Map<string, { amount: number; date: string | null; subjectId: string | null }>();
  if (refundIds.length > 0) {
    const { data } = await supabaseServer
      .from('refunds')
      .select('id, amount, created_at, completed_at, subject_id')
      .in('id', refundIds);
    for (const r of (data ?? []) as Array<{
      id: string; amount: number | string | null; created_at: string | null;
      completed_at: string | null; subject_id: string | null;
    }>) {
      refundInfo.set(r.id, {
        amount: Number(r.amount ?? 0),
        date: r.completed_at ?? r.created_at,
        subjectId: r.subject_id,
      });
    }
  }

  const subjectIds = Array.from(
    new Set(Array.from(refundInfo.values()).map((r) => r.subjectId).filter((id): id is string => Boolean(id)))
  );
  const titles = new Map<string, string>();
  const codes = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data } = await supabaseServer.from('subjects').select('id, name, join_code').in('id', subjectIds);
    for (const s of (data ?? []) as Array<{ id: string; name: string | null; join_code: string | null }>) {
      if (s.name) titles.set(s.id, s.name);
      if (s.join_code) codes.set(s.id, s.join_code);
    }
  }

  const items = breakdown.rows.map((r) => {
    const info = r.refundId ? refundInfo.get(r.refundId) : undefined;
    const subjectId = info?.subjectId ?? null;
    return {
      id: r.id,
      reason: r.reason,
      /** What is still owed on this row. */
      amount: fromCents(r.remainingCents),
      /** What the row was booked for, before any settlement took part of it. */
      bookedAmount: fromCents(r.amountCents),
      createdAt: r.createdAt,
      refundId: r.refundId,
      refundAmount: info?.amount ?? null,
      refundDate: info?.date ?? null,
      subjectName: subjectId ? (titles.get(subjectId) ?? null) : null,
      subjectCode: subjectId ? (codes.get(subjectId) ?? null) : null,
    };
  });

  return NextResponse.json({
    success: true,
    total: fromCents(breakdown.totalCents),
    feeTotal: fromCents(breakdown.feeCents),
    refundTotal: fromCents(breakdown.refundCents),
    items,
  });
}
