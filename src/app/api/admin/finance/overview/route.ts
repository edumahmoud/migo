import { NextRequest, NextResponse } from 'next/server';
import { refundFeeIsLost } from '@/lib/finance/refund-fee-policy';
import { supabaseServer } from '@/lib/supabase-server';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import {
  type ExpenseInput, type Group, type LedgerInput, type MarginEvent, type PeriodKey,
  avgC, cairoDay, cairoDayHour, cairoToday, defaultGroup, expenseOccurrences, fromCents, groupKey,
  marginPoints, pctChange, previousPeriod, resolvePeriod, summarize, toCents, trendPoints,
} from '@/lib/finance/statement';
import { LEDGER_COLS, classifyLedgerRows, loadOrderFeeInfo, loadRefundInfo } from '@/lib/finance/ledger-summary';

/**
 * GET /api/admin/finance/overview?period=today|7d|month|last_month|year|all|custom&from=&to=&group=day|month|year
 *
 * One server-side income statement for the period (see lib/finance/statement.ts). Every card on the dashboard
 * is taken from the same per-order figures, so the cards and the statement always match.
 */
const PERIODS: PeriodKey[] = ['today', '7d', 'month', 'last_month', 'year', 'all', 'custom'];

/** A coin top-up row as the finance statement needs it. */
interface CoinOrderRow {
  id: string;
  price_egp: number | string;
  gateway_fee: number | string | null;
  gateway_fee_vat: number | string | null;
  gateway_fee_source: string | null;
  status: string;
  provider_txn_id: string | null;
  paid_at: string | null;
  created_at: string;
}

async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 200_000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}


export async function GET(request: NextRequest) {
  const auth = await requireCapability(request, 'financials.read');
  if (!auth.success) return authErrorResponse(auth);

  const sp = request.nextUrl.searchParams;
  const periodKey = (PERIODS.includes(sp.get('period') as PeriodKey) ? sp.get('period') : 'month') as PeriodKey;
  const today = cairoToday();

  try {
    const [ledger, expensesRaw, gateways, refundsAll, payoutsAll, coinOrders] = await Promise.all([
      pageAll<LedgerInput>((a, b) => supabaseServer.from('financial_ledger').select(LEDGER_COLS).order('created_at', { ascending: true }).range(a, b)),
      pageAll<ExpenseInput & { amount: number | string }>((a, b) => supabaseServer.from('platform_expenses').select('id, title, category, amount, expense_date, recurrence, recurrence_end').range(a, b)),
      supabaseServer.from('payment_gateways').select('id, provider, display_name'),
      // Completed refunds and completed payouts: what the teacher balance has to net out.
      pageAll<{ teacher_part: number | string | null }>((a, b) => supabaseServer.from('refunds').select('teacher_part').eq('status', 'completed').range(a, b)),
      pageAll<{ amount: number | string | null; created_at: string }>((a, b) => supabaseServer.from('teacher_payouts').select('amount, created_at').eq('status', 'completed').range(a, b)),
      // Coins: a money rail of its own (no course order, no ledger row), so it is read here rather
      // than through financial_ledger — but it is revenue, and leaving it out overstated profit.
      pageAll<CoinOrderRow>((a, b) => supabaseServer
        .from('coin_orders')
        .select('id, price_egp, gateway_fee, gateway_fee_vat, gateway_fee_source, status, provider_txn_id, paid_at, created_at')
        .order('created_at', { ascending: true })
        .range(a, b)),
    ]);

    const earliestLedger = ledger.length ? cairoDay(ledger[0].created_at) : today;
    const earliestExpense = expensesRaw.reduce((m, e) => (e.expense_date < m ? e.expense_date : m), today);
    const { from, to } = resolvePeriod(periodKey, today, { from: sp.get('from') ?? undefined, to: sp.get('to') ?? undefined }, earliestLedger < earliestExpense ? earliestLedger : earliestExpense);
    // Comparison basis: same range one day / month / year earlier (every year stays in the database; nothing is pruned).
    const cmpParam = sp.get('compare');
    const shiftBack = (iso: string, unit: 'day' | 'month' | 'year'): string => {
      const [y, m, d] = iso.split('-').map(Number);
      const base = new Date(Date.UTC(y, m - 1, d));
      if (unit === 'day') base.setUTCDate(base.getUTCDate() - 1);
      else {
        const ty = unit === 'year' ? y - 1 : (m === 1 ? y - 1 : y);
        const tm = unit === 'year' ? m : (m === 1 ? 12 : m - 1);
        const last = new Date(Date.UTC(ty, tm, 0)).getUTCDate();
        return `${String(ty).padStart(4, '0')}-${String(tm).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
      }
      return base.toISOString().slice(0, 10);
    };
    const prev = cmpParam === 'day' || cmpParam === 'month' || cmpParam === 'year'
      ? { from: shiftBack(from, cmpParam), to: shiftBack(to, cmpParam) }
      : previousPeriod(from, to);
    const groupParam = sp.get('group');
    const group: Group = groupParam === 'hour' || groupParam === 'day' || groupParam === 'month' || groupParam === 'year' ? groupParam : defaultGroup(from, to);

    const inRange = (iso: string, f: string, t: string) => { const d = cairoDay(iso); return d >= f && d <= t; };
    const curRows = ledger.filter((r) => inRange(r.created_at, from, to));
    const prevRows = ledger.filter((r) => inRange(r.created_at, prev.from, prev.to));

    // Fee snapshot per order (only for the orders we need) and the per-order
    // classification. Both live in lib/finance/ledger-summary.ts and are shared with
    // the transaction log, so the overview cards and the log tab cannot disagree
    // about the same period.
    const warnings: string[] = [];
    const [info, refundInfo] = await Promise.all([
      loadOrderFeeInfo([...curRows, ...prevRows].map((r) => r.order_id), warnings),
      loadRefundInfo([...curRows, ...prevRows].map((r) => r.id), warnings),
    ]);
    const providerOf = new Map<string, string>(
      ((gateways.data ?? []) as Array<{ id: string; provider: string | null }>)
        .filter((g) => !!g.provider)
        .map((g) => [g.id, g.provider as string]),
    );
    const cur = classifyLedgerRows(curRows, info, ledger, refundInfo, providerOf);
    const prv = classifyLedgerRows(prevRows, info, ledger, refundInfo, providerOf);

    const expensesIn = (f: string, t: string) => expensesRaw.flatMap((e) => expenseOccurrences(e, f, t));
    const curOcc = expensesIn(from, to);
    const prevOcc = expensesIn(prev.from, prev.to);
    const sum = (a: { amountCents: number }[]) => a.reduce((s, x) => s + x.amountCents, 0);

    const T = summarize(cur, sum(curOcc));
    const P = summarize(prv, sum(prevOcc));

    // ── coins: the second revenue rail, on the same period and the same day boundaries ──
    // Revenue counts what was delivered (`credited`): that is when the buyer's money turned into
    // coins we owe them nothing for. The fee is what the gateway itself reported on the transaction
    // (coin_orders.gateway_fee + gateway_fee_vat); an order whose fee has not been read yet is
    // counted in `missingFees` instead of being assumed fee-free.
    const coinsIn = (f: string, t: string) => coinOrders.filter((r) => {
      const d = cairoDay(r.created_at);
      return d >= f && d <= t;
    });
    const coinTotals = (rows: CoinOrderRow[]) => {
      let grossC = 0, feeC = 0, count = 0, missingFees = 0, stranded = 0;
      for (const r of rows) {
        const paidEvidence = !!r.provider_txn_id || !!r.paid_at;
        if (r.status === 'cancelled' && paidEvidence) stranded += 1;
        if (r.status !== 'credited') continue;
        count += 1;
        grossC += toCents(r.price_egp);
        if (r.gateway_fee_source === null || r.gateway_fee_source === undefined) {
          missingFees += 1;
          continue;
        }
        feeC += toCents(r.gateway_fee) + toCents(r.gateway_fee_vat);
      }
      return { grossC, feeC, netC: grossC - feeC, count, missingFees, stranded };
    };
    const C = coinTotals(coinsIn(from, to));
    const CP = coinTotals(coinsIn(prev.from, prev.to));

    // ── trend (per day / month / year) ──
    // Same rules as the statement cards: a refunded order carries its refund and its gateway fee (which
    // stays a cost), so a bucket that only saw a refund still shows up, with a negative profit.
    const trend = trendPoints(
      cur,
      curOcc,
      (r) => (group === 'hour' ? cairoDayHour(r.row.created_at) : groupKey(cairoDay(r.row.created_at), group)),
      (o) => (group === 'hour' ? `${o.date} 00` : groupKey(o.date, group)),
    ).map((p) => ({
      key: p.key, gross: fromCents(p.grossC), teachers: fromCents(p.teachersC), platform: fromCents(p.platformC), fees: fromCents(p.feesC),
      refunds: fromCents(p.refundsC), refundFees: fromCents(p.refundFeesC), expenses: fromCents(p.expensesC),
      netProfit: fromCents(p.netProfitC), platformGross: fromCents(p.platformGrossC),
    }));

    // ── counts per bucket ──
    // The counting cards (subscriptions, courses sold, distinct students) need their own
    // series, and the money trend cannot answer for them. Same rows, same buckets as the
    // money trend, so the last point of each line equals the card above it.
    const bucketOf = (iso: string) => (group === 'hour' ? cairoDayHour(iso) : groupKey(cairoDay(iso), group));
    const perBucket = new Map<string, { subs: number; students: Set<string>; courses: Set<string> }>();
    for (const r of cur) {
      if (r.kind === 'pending' || r.kind === 'failed') continue;
      const k = bucketOf(r.row.created_at);
      const entry = perBucket.get(k) ?? { subs: 0, students: new Set<string>(), courses: new Set<string>() };
      entry.subs += 1;
      if (r.row.student_id) entry.students.add(r.row.student_id);
      if (r.row.subject_id) entry.courses.add(r.row.subject_id);
      perBucket.set(k, entry);
    }
    const seenStudents = new Set<string>();
    const seenCourses = new Set<string>();
    const countTrend = trend.map((p) => {
      const entry = perBucket.get(p.key);
      entry?.students.forEach((id) => seenStudents.add(id));
      entry?.courses.forEach((id) => seenCourses.add(id));
      return {
        key: p.key,
        subscriptions: entry?.subs ?? 0,
        // Distinct so far in the period, not the sum of per-bucket distincts: the card
        // counts distinct students and distinct courses, so the line has to as well.
        coursesSold: seenCourses.size,
        students: seenStudents.size,
      };
    });

    // ── margin events: one point per money movement (purchase / refund / expense) ──
    // A purchase adds platform+gross+fees at payment time; a refund removes them at
    // refund time (status flip → updated_at); an expense counts on its date. The
    // running margin uses the same formula as the margin card, so the last point
    // always equals the card: netProfit / netReceived.
    const events: MarginEvent[] = [];
    for (const r of cur) {
      if (r.kind === 'paid') {
        events.push({ t: r.row.created_at, kind: 'paid', dP: r.platformC, dG: r.grossC, dF: r.feeC });
        // A partial refund comes back on the row that is still `paid`: it gives back the
        // platform share it took and the money the student received, on the day it happened.
        if (r.refundedCents > 0) {
          events.push({ t: r.row.updated_at ?? r.row.created_at, kind: 'refund', dP: -r.refundedPlatformCents, dR: r.refundedCents });
        }
      } else if (r.kind === 'refund') {
        events.push({ t: r.row.created_at, kind: 'paid', dP: r.platformC, dG: r.grossC, dF: r.feeC });
        // The refund hands back the platform share. The gateway fee comes back too when the
        // gateway does not charge a refunded payment (refund-fee-policy.ts): the fee added at
        // payment time is given back with a negative dF, and the platform's drop is its share
        // alone. Under 'charged' the fee stays a cost and the drop includes it.
        const feeStays = refundFeeIsLost(r.provider);
        events.push({
          t: r.row.updated_at ?? r.row.created_at,
          kind: 'refund',
          dP: -(r.platformC + (feeStays ? r.feeC : 0)),
          dF: feeStays ? 0 : -r.feeC,
          dR: r.grossC,
        });
      }
    }
    for (const o of curOcc) events.push({ t: `${o.date}T00:00:00`, kind: 'expense', dE: o.amountCents });
    events.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    const marginEvents = marginPoints(events);

    // ── expenses by category / group ──
    const byCat = new Map<string, number>(); for (const o of curOcc) byCat.set(o.category, (byCat.get(o.category) ?? 0) + o.amountCents);
    const byGroup = new Map<string, number>(); for (const o of curOcc) { const k = groupKey(o.date, group === 'hour' ? 'day' : group); byGroup.set(k, (byGroup.get(k) ?? 0) + o.amountCents); }

    // ── by gateway / by fee mode ──
    const gwName = new Map<string, string>(((gateways.data ?? []) as Array<{ id: string; display_name: string }>).map((g) => [g.id, g.display_name]));
    const byGateway = new Map<string, { name: string; count: number; gross: number; fees: number; refunded: number }>();
    const byMode = new Map<string, { count: number; gross: number; fees: number; refunded: number }>();
    const byTeacher = new Map<string, { count: number; gross: number; teacher: number; platform: number }>();
    const bySubject = new Map<string, { count: number; gross: number; teacher: number; platform: number }>();
    for (const r of cur) {
      if (r.kind === 'pending' || r.kind === 'failed') continue;
      // A refunded order still ran through its gateway and paid its fee, so the
      // gateway and fee-mode breakdowns include it (the money columns stay what was
      // charged); the teacher/subject breakdowns stay on the money that stuck.
      const gk = r.row.gateway_id ?? 'none';
      const g = byGateway.get(gk) ?? { name: r.row.gateway_id ? (gwName.get(r.row.gateway_id) ?? '—') : '', count: 0, gross: 0, fees: 0, refunded: 0 };
      g.count++; g.gross += r.grossC; g.fees += r.feeC; if (r.kind === 'refund') g.refunded++; byGateway.set(gk, g);
      const m = byMode.get(r.feeMode) ?? { count: 0, gross: 0, fees: 0, refunded: 0 }; m.count++; m.gross += r.grossC; m.fees += r.feeC; if (r.kind === 'refund') m.refunded++; byMode.set(r.feeMode, m);
      if (r.kind !== 'paid') continue;
      if (r.row.teacher_id) { const t = byTeacher.get(r.row.teacher_id) ?? { count: 0, gross: 0, teacher: 0, platform: 0 }; t.count++; t.gross += r.grossC; t.teacher += r.teacherC; t.platform += r.platformC; byTeacher.set(r.row.teacher_id, t); }
      if (r.row.subject_id) { const s = bySubject.get(r.row.subject_id) ?? { count: 0, gross: 0, teacher: 0, platform: 0 }; s.count++; s.gross += r.grossC; s.teacher += r.teacherC; s.platform += r.platformC; bySubject.set(r.row.subject_id, s); }
    }
    const top = <V extends { gross: number }>(m: Map<string, V>) => [...m.entries()].sort(([, a], [, b]) => b.gross - a.gross).slice(0, 5);
    const topTeachers = top(byTeacher); const topSubjects = top(bySubject);
    const [users, subjects, studentsHead, activeHead, ordersPending, freeSubsHead] = await Promise.all([
      topTeachers.length ? supabaseServer.from('users').select('id, name').in('id', topTeachers.map(([id]) => id)) : Promise.resolve({ data: [] }),
      topSubjects.length ? supabaseServer.from('subjects').select('id, name').in('id', topSubjects.map(([id]) => id)) : Promise.resolve({ data: [] }),
      supabaseServer.from('users').select('id', { count: 'exact', head: true }).eq('role', 'student'),
      supabaseServer.from('subject_students').select('subject_id', { count: 'exact', head: true }).eq('status', 'approved'),
      supabaseServer.from('orders').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      // Free subscriptions: an approved seat that costs nothing, counted only
      // while it runs - a free plan inside its period, or an admin grant inside
      // its grant window. Grants carry no order and no ledger row, so they never
      // reach the paid cards or the revenue above.
      supabaseServer.from('subject_students').select('id', { count: 'exact', head: true }).eq('status', 'approved').or('and(monthly_price.eq.0,or(current_period_end.is.null,current_period_end.gt.' + new Date().toISOString() + ')),and(enrollment_method.eq.admin_grant,grant_expires_at.gt.' + new Date().toISOString() + '))'),
    ]);
    const uName = new Map(((users.data ?? []) as Array<{ id: string; name: string | null }>).map((u) => [u.id, u.name ?? '—']));
    const sName = new Map(((subjects.data ?? []) as Array<{ id: string; name: string | null }>).map((u) => [u.id, u.name ?? '—']));

    // ── teacher payouts: accrued in period vs. what is still owed overall (a liability, not an expense) ──
    // The card is the teacher balance, not the sum of paid rows: every sale we counted
    // as earned, minus the shares completed refunds took back, minus what was paid out.
    // Same rule as the teacher's own statement closing balance, so the two agree even
    // when only part of a sale was refunded (the ledger row stays 'paid').
    let owedC = 0;
    for (const r of ledger) {
      if (r.status === 'paid' || r.status === 'settled' || r.status === 'refunded' || r.status === 'reversed') owedC += toCents(r.teacher_share);
    }
    owedC -= refundsAll.reduce((sum, r) => sum + toCents(r.teacher_part), 0);
    owedC -= payoutsAll.reduce((sum, p) => sum + toCents(p.amount), 0);
    // "Settled" is the payout record, not a ledger status: a settled sale that is
    // later refunded loses the 'settled' mark, so counting statuses reports 0.
    const settledAllC = payoutsAll.reduce((sum, p) => sum + toCents(p.amount), 0);
    const settledInPeriodC = payoutsAll
      .filter((p) => { const d = cairoDay(p.created_at); return d >= from && d <= to; })
      .reduce((sum, p) => sum + toCents(p.amount), 0);

    const m = (c: number) => fromCents(c);
    const n = T.paidCount;
    return NextResponse.json({
      success: true,
      warnings,
      period: { key: periodKey, from, to, prev, group },
      statement: {
        grossCollected: m(T.grossC), gatewayFees: m(T.feesC), refunds: m(T.refundsC), netReceived: m(T.netReceivedC),
        teachersShare: m(T.teachersC), platformGrossIncome: m(T.platformGrossC), refundFees: m(T.refundFeesC), expenses: m(T.expensesC), netProfit: m(T.netProfitC),
        marginPct: T.marginPct,
        check: { difference: m(T.checkDiffC), ok: T.checkOk },
        noGatewayData: { orders: T.noGatewayDataCount, gross: m(T.noGatewayDataGrossC) },
        // Coins are not in financial_ledger (that table is keyed to a course order, subject and
        // teacher), so the two rails are stated separately and then added: the course profit line
        // above stays exactly what the course book says, and the total is what the platform made.
        coinRevenue: m(C.grossC),
        coinFees: m(C.feeC),
        coinNet: m(C.netC),
        totalNetProfit: m(T.netProfitC + C.netC),
      },
      coins: {
        gross: m(C.grossC),
        fees: m(C.feeC),
        net: m(C.netC),
        count: C.count,
        missingFees: C.missingFees,
        /** Paid at the gateway but not delivered — the number that must never be above zero. */
        stranded: C.stranded,
      },
      cards: {
        courseRevenue: m(T.courseRevenueC), grossCollected: m(T.grossC), teachersShare: m(T.teachersC), platformShare: m(T.platformGrossC), gatewayFees: m(T.feesC),
        registeredStudents: studentsHead.count ?? 0, subscriptions: n, coursesSold: T.coursesSold, uniqueStudents: T.uniqueStudents,
        freeSubscriptions: freeSubsHead.count ?? 0,
        avg: {
          perOrder: m(avgC(T.courseRevenueC, n)), perSubscription: m(avgC(T.grossC, n)),
          teacherPerSubscription: m(avgC(T.teachersC, n)), platformPerSubscription: m(avgC(T.platformGrossC, n)), feePerSubscription: m(avgC(T.feesC, n)),
          spendPerStudent: m(avgC(T.grossC, T.uniqueStudents)), subscriptionsPerStudent: T.uniqueStudents ? Math.round((n / T.uniqueStudents) * 100) / 100 : 0,
          revenuePerCourse: m(avgC(T.courseRevenueC, T.coursesSold)),
        },
      },
      extras: {
        refunds: { count: T.refundCount, amount: m(T.refundsC) },
        pendingPayments: T.pendingCount + (ordersPending.count ?? 0), failedPayments: T.failedCount,
        renewals: T.renewals, newSubscriptions: T.newSubs, activeSubscriptionsNow: activeHead.count ?? 0,
        byGateway: [...byGateway.values()].map((g) => ({ name: g.name, count: g.count, refunded: g.refunded, gross: m(g.gross), fees: m(g.fees) })),
        byFeeMode: [...byMode.entries()].map(([mode, v]) => ({ mode, count: v.count, refunded: v.refunded, gross: m(v.gross), fees: m(v.fees) })),
        topTeachers: topTeachers.map(([id, v]) => ({ name: uName.get(id) ?? '—', count: v.count, revenue: m(v.gross), teacherShare: m(v.teacher), platformShare: m(v.platform) })),
        topCourses: topSubjects.map(([id, v]) => ({ name: sName.get(id) ?? '—', count: v.count, revenue: m(v.gross), teacherShare: m(v.teacher), platformShare: m(v.platform) })),
        payouts: { owedToTeachers: m(owedC), settledAllTime: m(settledAllC), settledInPeriod: m(settledInPeriodC) },
      },
      comparison: {
        revenue: { current: m(T.courseRevenueC), previous: m(P.courseRevenueC), changePct: pctChange(T.courseRevenueC, P.courseRevenueC) },
        platformShare: { current: m(T.platformGrossC), previous: m(P.platformGrossC), changePct: pctChange(T.platformGrossC, P.platformGrossC) },
        netProfit: { current: m(T.netProfitC), previous: m(P.netProfitC), changePct: pctChange(T.netProfitC, P.netProfitC) },
        coins: { current: m(C.grossC), previous: m(CP.grossC), changePct: pctChange(C.grossC, CP.grossC) },
        subscriptions: { current: n, previous: P.paidCount, changePct: pctChange(n, P.paidCount) },
      },
      trend,
      countTrend,
      marginEvents,
      expenses: {
        total: m(T.expensesC),
        byCategory: [...byCat.entries()].map(([category, c]) => ({ category, amount: m(c) })).sort((a, b) => b.amount - a.amount),
        byGroup: [...byGroup.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, c]) => ({ key, amount: m(c) })),
      },
    });
  } catch (err) {
    console.error('[admin/finance/overview] failed', err instanceof Error ? err.message : String(err));
    return NextResponse.json({ success: false, error: 'تعذر تحميل اللوحة المالية' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
