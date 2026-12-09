/**
 * Loads one teacher's statement data and builds the month.
 *
 * Kept apart from the two routes (teacher + admin) so both read exactly the
 * same rows through the same code — the teacher's own statement and the admin's
 * view of it can never disagree.
 */
import { supabaseServer } from '@/lib/supabase-server';
import { pageRows } from './paging';
import { getEligibleLedgerEntries, getPendingWindowLedgerEntries } from '@/lib/payment/payout-domain/repository';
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
  /**
   * Machine-readable reasons the figures may be short of the truth. The route
   * passes them to the screen so a capped read never looks like a complete month.
   */
  warnings: string[];
}

export async function loadTeacherStatement(teacherId: string, month: string): Promise<StatementLoadResult> {
  let ledgerPage, refundPage, payoutPage;
  try {
    [ledgerPage, refundPage, payoutPage] = await Promise.all([
      pageRows<StatementSaleRow>((from, to) =>
        supabaseServer
          .from('financial_ledger')
          .select('id, created_at, teacher_share, gross_amount, status, subject_id, order_id, provider_payment_id')
          .eq('teacher_id', teacherId)
          .order('created_at', { ascending: true })
          .range(from, to)
      ),
      pageRows<StatementRefundRow>((from, to) =>
        supabaseServer
          .from('refunds')
          .select('id, created_at, completed_at, amount, teacher_part, status, subject_id, ledger_id, provider_refund_id')
          .eq('teacher_id', teacherId)
          .order('created_at', { ascending: true })
          .range(from, to)
      ),
      pageRows<StatementPayoutRow>((from, to) =>
        supabaseServer
          .from('teacher_payouts')
          .select('id, amount, status, created_at, executed_at')
          .eq('teacher_id', teacherId)
          .order('created_at', { ascending: true })
          .range(from, to)
      ),
    ]);
  } catch (err) {
    console.error('[teacher-statement] query error:', err instanceof Error ? err.message : err);
    return { statement: null as unknown as TeacherStatement, error: 'query_failed', warnings: [] };
  }
  const [openDebitCents, eligibleEntries, heldEntries] = await Promise.all([
    getOpenDebitCents(teacherId, 'EGP'),
    getEligibleLedgerEntries(teacherId),
    getPendingWindowLedgerEntries(teacherId),
  ]);

  const warnings: string[] = [];
  if (ledgerPage.truncated || refundPage.truncated || payoutPage.truncated) {
    warnings.push('statement_rows_truncated');
  }

  const sales = ledgerPage.rows;

  // Course names and codes for the sale and refund rows, one batch query.
  const refunds = refundPage.rows;
  const subjectIds = Array.from(
    new Set(
      [...sales.map((s) => s.subject_id), ...refunds.map((r) => r.subject_id)]
        .filter((id): id is string => Boolean(id))
    )
  );
  const titles = new Map<string, string>();
  const codes = new Map<string, string>();
  if (subjectIds.length > 0) {
    const { data: subjects } = await supabaseServer
      .from('subjects')
      .select('id, name, join_code')
      .in('id', subjectIds);
    for (const s of (subjects ?? []) as Array<{ id: string; name: string | null; join_code: string | null }>) {
      if (s.name) titles.set(s.id, s.name);
      if (s.join_code) codes.set(s.id, s.join_code);
    }
  }
  for (const s of sales) {
    s.subject_title = s.subject_id ? (titles.get(s.subject_id) ?? null) : null;
    s.subject_code = s.subject_id ? (codes.get(s.subject_id) ?? null) : null;
  }
  for (const r of refunds) {
    r.subject_title = r.subject_id ? (titles.get(r.subject_id) ?? null) : null;
    r.subject_code = r.subject_id ? (codes.get(r.subject_id) ?? null) : null;
  }

  const eligibleCents = eligibleEntries.reduce((sum, e) => sum + Math.round(Number(e.teacher_share ?? 0) * 100), 0);
  // Sales inside the refund window: in the statement, not payable yet.
  const heldCents = heldEntries.reduce((sum, e) => sum + Math.round(Number(e.teacher_share ?? 0) * 100), 0);

  const statement = buildStatement({
    month,
    sales,
    refunds,
    payouts: payoutPage.rows,
    openDebits: openDebitCents / 100,
    eligible: eligibleCents / 100,
    heldInWindow: heldCents / 100,
  });

  return { statement, error: null, warnings };
}
