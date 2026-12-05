/**
 * Loads one teacher's statement data and builds the month.
 *
 * Kept apart from the two routes (teacher + admin) so both read exactly the
 * same rows through the same code — the teacher's own statement and the admin's
 * view of it can never disagree.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { getEligibleLedgerEntries } from '@/lib/payment/payout-domain/repository';
import { getOpenDebitCents } from './teacher-debits';
import {
  buildStatement,
  type StatementPayoutRow,
  type StatementRefundRow,
  type StatementSaleRow,
  type TeacherStatement,
} from './teacher-statement';

export interface StatementLoadResult {
  statement: TeacherStatement;
  error: string | null;
}

export async function loadTeacherStatement(teacherId: string, month: string): Promise<StatementLoadResult> {
  const [ledgerRes, refundsRes, payoutsRes, openDebitCents, eligibleEntries] = await Promise.all([
    supabaseServer
      .from('financial_ledger')
      .select('id, created_at, teacher_share, gross_amount, status, subject_id')
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: true })
      .limit(5000),
    supabaseServer
      .from('refunds')
      .select('id, created_at, completed_at, amount, teacher_part, status')
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: true })
      .limit(5000),
    supabaseServer
      .from('teacher_payouts')
      .select('id, amount, status, created_at, executed_at')
      .eq('teacher_id', teacherId)
      .order('created_at', { ascending: true })
      .limit(5000),
    getOpenDebitCents(teacherId, 'EGP'),
    getEligibleLedgerEntries(teacherId),
  ]);

  if (ledgerRes.error || refundsRes.error || payoutsRes.error) {
    console.error(
      '[teacher-statement] query error:',
      ledgerRes.error?.message ?? refundsRes.error?.message ?? payoutsRes.error?.message
    );
    return { statement: null as unknown as TeacherStatement, error: 'query_failed' };
  }

  const sales = (ledgerRes.data ?? []) as StatementSaleRow[];

  // Course names for the sale rows, one batch query.
  const subjectIds = Array.from(
    new Set(sales.map((s) => s.subject_id).filter((id): id is string => Boolean(id)))
  );
  const titles = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data: subjects } = await supabaseServer.from('subjects').select('id, name').in('id', subjectIds);
    for (const s of (subjects ?? []) as Array<{ id: string; name: string | null }>) {
      if (s.name) titles.set(s.id, s.name);
    }
  }
  for (const s of sales) {
    s.subject_title = s.subject_id ? (titles.get(s.subject_id) ?? null) : null;
  }

  const eligibleCents = eligibleEntries.reduce((sum, e) => sum + Math.round(Number(e.teacher_share ?? 0) * 100), 0);

  const statement = buildStatement({
    month,
    sales,
    refunds: (refundsRes.data ?? []) as StatementRefundRow[],
    payouts: (payoutsRes.data ?? []) as StatementPayoutRow[],
    openDebits: openDebitCents / 100,
    eligible: eligibleCents / 100,
  });

  return { statement, error: null };
}
