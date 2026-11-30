import { NextRequest, NextResponse } from 'next/server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { getPayoutDetails } from '@/lib/payment/payout-domain/service';
import { getPayoutLedgerEntries } from '@/lib/payment/payout-domain/repository';
import { supabaseServer } from '@/lib/supabase-server';

interface Ctx { params: Promise<{ id: string }> }

export async function GET(request: NextRequest, ctx: Ctx) {
  const auth = await requireTeacher(request);
  if (!auth.success) return authErrorResponse(auth);
  const teacherId = auth.user.id; // server-side only
  const { id } = await ctx.params;

  const details = await getPayoutDetails(id, teacherId);
  if (!details) return NextResponse.json({ success: false, error: 'المدفوع غير موجود' }, { status: 404 });

  // The settlement's items: every ledger entry this payout covered, with its course and student (the teacher's own data only).
  const entries = await getPayoutLedgerEntries(id);
  const ledgerIds = entries.map((e) => e.ledger_id);
  const ledgerMap = new Map<string, { created_at: string; subject_id: string | null; student_id: string | null }>();
  const subjectNames = new Map<string, string>();
  const studentNames = new Map<string, string>();
  if (ledgerIds.length > 0) {
    const { data: ledger } = await supabaseServer
      .from('financial_ledger')
      .select('id, created_at, subject_id, student_id')
      .in('id', ledgerIds)
      .eq('teacher_id', teacherId);
    for (const l of (ledger ?? []) as { id: string; created_at: string; subject_id: string | null; student_id: string | null }[]) ledgerMap.set(l.id, l);
    const subjectIds = [...new Set([...ledgerMap.values()].map((l) => l.subject_id).filter(Boolean))] as string[];
    const studentIds = [...new Set([...ledgerMap.values()].map((l) => l.student_id).filter(Boolean))] as string[];
    if (subjectIds.length > 0) {
      const { data } = await supabaseServer.from('subjects').select('id, name').in('id', subjectIds);
      for (const r of (data ?? []) as { id: string; name: string | null }[]) subjectNames.set(r.id, r.name ?? '—');
    }
    if (studentIds.length > 0) {
      const { data } = await supabaseServer.from('users').select('id, name').in('id', studentIds);
      for (const r of (data ?? []) as { id: string; name: string | null }[]) studentNames.set(r.id, r.name ?? '—');
    }
  }
  const items = entries
    .filter((e) => ledgerMap.has(e.ledger_id))
    .map((e) => {
      const l = ledgerMap.get(e.ledger_id)!;
      return {
        ledger_id: e.ledger_id,
        sale_date: l.created_at,
        settled_at: e.settled_at,
        amount: Number(e.amount_settled).toFixed(2),
        currency: e.currency,
        subject_name: (l.subject_id && subjectNames.get(l.subject_id)) || '—',
        student_name: (l.student_id && studentNames.get(l.student_id)) || '—',
      };
    });

  return NextResponse.json({ success: true, payout: details, items });
}
