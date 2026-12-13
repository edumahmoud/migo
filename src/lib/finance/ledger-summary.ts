/**
 * One loader for the admin money screens.
 *
 * The admin finance dashboard (نظرة عامة) and the transaction log (سجل العمليات)
 * used to add up the same ledger two different ways: the dashboard in TypeScript
 * (`lib/finance/statement.ts`), the log through the SQL RPC
 * `get_financial_summary`. The two disagreed on the same period — the RPC counted
 * refunded rows as income and subtracted the gateway fee twice — so one page could
 * show two different "net platform revenue" figures.
 *
 * Everything here funnels both screens through `classifyRow` + `summarize`, the
 * functions the dashboard already used, so a card on the log tab and the same
 * figure on the overview always come from one calculation.
 */
import { supabaseServer } from '@/lib/supabase-server';
import {
  classifyRow,
  type LedgerInput,
  type OrderFeeInfo,
  type PerRow,
  type RefundInfo,
  toCents,
} from './statement';

/** The ledger columns every money screen reads. Nothing secret (`payment_id` stays out). */
export const LEDGER_COLS =
  'id, order_id, student_id, subject_id, teacher_id, gateway_id, status, created_at, updated_at, gross_amount, teacher_share, platform_share, gateway_fee, gateway_fee_mode, gateway_fee_platform, gateway_order_id';

const chunk = <T,>(arr: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
};

/**
 * Every ledger row matching the caller's filters, oldest first, paged so a large
 * table cannot be silently truncated at PostgREST's row limit.
 */
export async function pageLedgerRows(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  warnings?: string[]
): Promise<LedgerInput[]> {
  const out: LedgerInput[] = [];
  for (let from = 0; from < 200_000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as LedgerInput[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
  // Stopped at the ceiling with rows still coming: the figures below are short.
  warnings?.push('ledger_rows_truncated');
  return out;
}

/**
 * The gateway-fee snapshot of each order, exactly as the dashboard reads it:
 * fees saved in `order_fees` for a real gateway (a fee row whose code is the
 * gateway itself is the fee, not a commission) plus the course base price.
 */
export async function loadOrderFeeInfo(
  orderIds: Array<string | null>,
  warnings?: string[]
): Promise<Map<string, OrderFeeInfo>> {
  const info = new Map<string, OrderFeeInfo>();
  const ids = [...new Set(orderIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return info;

  const { data: gateways, error: gwErr } = await supabaseServer.from('payment_gateways').select('id, provider');
  if (gwErr) warnings?.push('fees_incomplete');
  const providerSet = new Set(((gateways ?? []) as Array<{ provider: string }>).map((g) => g.provider));

  for (const batch of chunk(ids, 100)) {
    const [fees, orders] = await Promise.all([
      supabaseServer
        .from('order_fees')
        .select('order_id, code, calculated_amount, gateway_provider, charge_mode')
        .in('order_id', batch),
      supabaseServer.from('orders').select('id, base_amount').in('id', batch),
    ]);
    // A fee or order read that failed leaves rows with no gateway data; say so
    // instead of letting the totals pass for complete.
    if (fees.error || orders.error) warnings?.push('fees_incomplete');
    const feeSum = new Map<string, number>();
    const hasGw = new Set<string>();
    for (const f of (fees.data ?? []) as Array<{ order_id: string; code: string; calculated_amount: number | string; gateway_provider: string | null }>) {
      if (f.gateway_provider || providerSet.has(f.code)) {
        hasGw.add(f.order_id);
        feeSum.set(f.order_id, (feeSum.get(f.order_id) ?? 0) + toCents(f.calculated_amount));
      }
    }
    for (const o of (orders.data ?? []) as Array<{ id: string; base_amount: number | string | null }>) {
      info.set(o.id, {
        fee: hasGw.has(o.id) ? (feeSum.get(o.id) ?? 0) / 100 : null,
        base: o.base_amount === null ? null : Number(o.base_amount),
      });
    }
  }
  return info;
}

/**
 * Completed refunds per ledger row.
 *
 * A partial refund leaves the ledger row `paid` and keeps the money that came back
 * in `refunds`; without this the dashboard would show the whole payment as collected
 * and no refund at all. `teacher_part` + `platform_part` are the split the refund was
 * executed with and always add up to the refunded amount.
 */
export async function loadRefundInfo(
  ledgerIds: Array<string | null>,
  warnings?: string[]
): Promise<Map<string, RefundInfo>> {
  const out = new Map<string, RefundInfo>();
  const ids = [...new Set(ledgerIds.filter((x): x is string => !!x))];
  if (ids.length === 0) return out;

  for (const batch of chunk(ids, 100)) {
    const { data, error } = await supabaseServer
      .from('refunds')
      .select('ledger_id, amount, teacher_part, platform_part')
      .in('ledger_id', batch)
      .eq('status', 'completed');
    if (error) {
      warnings?.push('refunds_incomplete');
      continue;
    }
    for (const r of (data ?? []) as Array<{
      ledger_id: string; amount: number | string;
      teacher_part: number | string | null; platform_part: number | string | null;
    }>) {
      const amountCents = toCents(r.amount);
      const teacherCents = toCents(r.teacher_part ?? 0);
      const platformCents = r.platform_part === null ? amountCents - teacherCents : toCents(r.platform_part);
      const cur = out.get(r.ledger_id) ?? { amountCents: 0, teacherCents: 0, platformCents: 0 };
      cur.amountCents += amountCents;
      cur.teacherCents += teacherCents;
      cur.platformCents += platformCents;
      out.set(r.ledger_id, cur);
    }
  }
  return out;
}

/**
 * Classify ledger rows into the per-order figures the statement uses.
 *
 * `renewalBasis` is the whole ledger when the caller only holds a slice of it
 * (a period): a student's first purchase of a course is a new subscription even
 * when the earlier rows sit outside the period.
 */
export function classifyLedgerRows(
  ledger: LedgerInput[],
  info: Map<string, OrderFeeInfo>,
  renewalBasis: LedgerInput[] = ledger,
  refunds?: Map<string, RefundInfo>,
  /** gateway_id -> provider name, so each row's refund-fee policy can be read. */
  providerOf?: Map<string, string>
): PerRow[] {
  const firstSeen = new Map<string, string>();
  for (const r of renewalBasis) {
    if (r.status === 'pending' || r.status === 'failed' || !r.student_id || !r.subject_id) continue;
    const k = `${r.student_id}|${r.subject_id}`;
    if (!firstSeen.has(k)) firstSeen.set(k, r.id);
  }
  return ledger.map((r) =>
    classifyRow(
      r,
      r.order_id ? info.get(r.order_id) : undefined,
      !!(r.student_id && r.subject_id) && firstSeen.get(`${r.student_id}|${r.subject_id}`) !== r.id,
      refunds?.get(r.id),
      r.gateway_id ? providerOf?.get(r.gateway_id) ?? null : null
    )
  );
}
