import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { gatewayTransactionRefFromReference } from '@/lib/payment/utils';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { fetchOnTopGatewayFees, splitLedgerRowForDisplay } from '@/lib/finance/on-top-fees';
import { LEDGER_COLS, classifyLedgerRows, loadOrderFeeInfo, loadRefundInfo, pageLedgerRows } from '@/lib/finance/ledger-summary';
import { fromCents, summarize, type LedgerInput } from '@/lib/finance/statement';

/**
 * GET /api/admin/financial-ledger
 *
 * Phase 12 — Financial Admin Dashboard data source.
 *
 * CRITICAL DESIGN RULES:
 *   1. `requireAdmin` is the auth gate. No client-supplied identity
 *      is ever trusted (no x-user-id, no user_id from query/body).
 *   2. The summary is computed SERVER-SIDE via the
 *      `public.get_financial_summary` SQL RPC. It is INDEPENDENT
 *      of pagination — it reflects ALL matching rows, not just the
 *      current page. `rows.reduce()` is FORBIDDEN for summary
 *      aggregation.
 *   3. `total_count` for pagination is computed via a separate
 *      `{ count: 'exact', head: true }` query, NOT from
 *      `rows.length`.
 *   4. `select('*')` is FORBIDDEN. The explicit column list
 *      EXCLUDES `payment_id` and `provider_payment_id` from the
 *      default response (operational secrets).
 *   5. Related names (student, teacher, subject, gateway) are
 *      fetched via BATCH LOOKUPS after fetching the paginated rows.
 *      This avoids PostgREST nested-join FK dependency — the
 *      financial_ledger snapshot columns intentionally have NO FK
 *      constraints. Missing referenced records return '—' (the
 *      ledger row remains visible).
 *
 * Query params (all optional):
 *   page           int > 0        (default: 1)
 *   page_size      one of 10|25|50|100  (default: 25)
 *   from_date      YYYY-MM-DD    (created_at >= start of day)
 *   to_date        YYYY-MM-DD    (created_at < start of next day — INCLUSIVE calendar day)
 *   teacher_id     UUID
 *   student_id     UUID
 *   subject_id     UUID
 *   gateway_id     UUID
 *   status         one of: paid|settled|refunded|reversed|pending|failed
 *
 * Response shape:
 *   {
 *     success: true,
 *     data: Array<AdminLedgerRow>,
 *     pagination: { page, page_size, total_count, total_pages },
 *     summary: {
 *       total_gross, total_platform_share, total_teacher_share,
 *       total_gateway_fees, net_platform_revenue, transaction_count
 *     },
 *     status_breakdown: {
 *       paid, settled, refunded, reversed, pending, failed
 *     }
 *   }
 */

// ─── Validation constants ───
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_STATUSES = ['pending', 'paid', 'failed', 'refunded', 'reversed', 'settled'];
const ALLOWED_PAGE_SIZES = [10, 25, 50, 100];

interface PaginationMeta {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
}

interface SummaryMeta {
  total_gross: string;
  total_platform_share: string;
  total_teacher_share: string;
  total_gateway_fees: string;
  net_platform_revenue: string;
  transaction_count: number;
  // v110: new fields (matching teacher dashboard)
  unique_students: number;
  active_subscriptions: number;
  successful_count: number;
  avg_student_revenue: string;
  avg_transaction_value: string;
}

interface StatusBreakdown {
  paid: number;
  settled: number;
  refunded: number;
  reversed: number;
  pending: number;
  failed: number;
}

/**
 * Convert a YYYY-MM-DD date string to a UTC timestamp:
 *   - `from_date` → start of day: "2026-09-01T00:00:00Z"
 *   - `to_date`   → start of NEXT day: "2026-09-27T00:00:00Z" (so
 *     the WHERE uses `< p_to_date` and includes the entire calendar day).
 */
function dateToUtcStartOfDay(dateStr: string, isToDate: boolean = false): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (isToDate) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString();
}

export async function GET(request: NextRequest) {
  const authResult = await requireCapability(request, 'ledger.read');
  if (!authResult.success) return authErrorResponse(authResult);

  // ─── Parse + validate query params ───
  const { searchParams } = request.nextUrl;
  const rawPage = searchParams.get('page');
  const rawPageSize = searchParams.get('page_size');
  const fromDateRaw = searchParams.get('from_date');
  const toDateRaw = searchParams.get('to_date');
  const teacherId = searchParams.get('teacher_id');
  const studentId = searchParams.get('student_id');
  const subjectId = searchParams.get('subject_id');
  const gatewayId = searchParams.get('gateway_id');
  const status = searchParams.get('status');

  // Page validation
  let page = 1;
  if (rawPage !== null) {
    const parsed = parseInt(rawPage, 10);
    if (!Number.isFinite(parsed) || parsed < 1) {
      return NextResponse.json(
        { success: false, error: 'page يجب أن يكون عدد صحيح موجب' },
        { status: 400 }
      );
    }
    page = parsed;
  }

  // Page size validation
  let pageSize = 25;
  if (rawPageSize !== null) {
    const parsed = parseInt(rawPageSize, 10);
    if (!Number.isFinite(parsed) || !ALLOWED_PAGE_SIZES.includes(parsed)) {
      return NextResponse.json(
        {
          success: false,
          error: `page_size يجب أن يكون أحد: ${ALLOWED_PAGE_SIZES.join(', ')}`,
        },
        { status: 400 }
      );
    }
    pageSize = parsed;
  }

  // Date validation
  if (fromDateRaw !== null && !DATE_REGEX.test(fromDateRaw)) {
    return NextResponse.json(
      { success: false, error: 'from_date يجب أن يكون بصيغة YYYY-MM-DD' },
      { status: 400 }
    );
  }
  if (toDateRaw !== null && !DATE_REGEX.test(toDateRaw)) {
    return NextResponse.json(
      { success: false, error: 'to_date يجب أن يكون بصيغة YYYY-MM-DD' },
      { status: 400 }
    );
  }
  if (fromDateRaw && toDateRaw && fromDateRaw > toDateRaw) {
    return NextResponse.json(
      { success: false, error: 'from_date يجب أن يكون قبل أو يساوي to_date' },
      { status: 400 }
    );
  }

  // UUID validation
  if (teacherId !== null && !UUID_REGEX.test(teacherId)) {
    return NextResponse.json({ success: false, error: 'teacher_id غير صالح' }, { status: 400 });
  }
  if (studentId !== null && !UUID_REGEX.test(studentId)) {
    return NextResponse.json({ success: false, error: 'student_id غير صالح' }, { status: 400 });
  }
  if (subjectId !== null && !UUID_REGEX.test(subjectId)) {
    return NextResponse.json({ success: false, error: 'subject_id غير صالح' }, { status: 400 });
  }
  if (gatewayId !== null && !UUID_REGEX.test(gatewayId)) {
    return NextResponse.json({ success: false, error: 'gateway_id غير صالح' }, { status: 400 });
  }

  // Status validation
  if (status !== null && !ALLOWED_STATUSES.includes(status)) {
    return NextResponse.json(
      {
        success: false,
        error: `status غير صالح. القيم المسموحة: ${ALLOWED_STATUSES.join(', ')}`,
      },
      { status: 400 }
    );
  }

  // ─── Normalize dates for the RPC + ledger queries ───
  const fromDateNormalized = fromDateRaw ? dateToUtcStartOfDay(fromDateRaw, false) : null;
  const toDateNormalized = toDateRaw ? dateToUtcStartOfDay(toDateRaw, true) : null;

  // ─── Build filter base (reused by RPC + ledger SELECT + count) ───
  type FilterMap = Record<string, { op: 'eq' | 'gte' | 'lt'; value: string }>;
  const filters: FilterMap = {};
  if (teacherId) filters.teacher_id = { op: 'eq', value: teacherId };
  if (studentId) filters.student_id = { op: 'eq', value: studentId };
  if (subjectId) filters.subject_id = { op: 'eq', value: subjectId };
  if (gatewayId) filters.gateway_id = { op: 'eq', value: gatewayId };
  if (status) filters.status = { op: 'eq', value: status };
  if (fromDateNormalized) filters.from_date = { op: 'gte', value: fromDateNormalized };
  if (toDateNormalized) filters.to_date = { op: 'lt', value: toDateNormalized };

  // Helper to apply filters to any query builder
  const applyFilters = <T>(q: T): T => {
    let query = q as unknown as {
      eq(col: string, val: string): unknown;
      gte(col: string, val: string): unknown;
      lt(col: string, val: string): unknown;
    };
    for (const [col, { op, value }] of Object.entries(filters)) {
      const realCol = col === 'from_date' ? 'created_at' : col === 'to_date' ? 'created_at' : col;
      if (op === 'eq') query = query.eq(realCol, value) as typeof query;
      else if (op === 'gte') query = query.gte(realCol, value) as typeof query;
      else if (op === 'lt') query = query.lt(realCol, value) as typeof query;
    }
    return query as unknown as T;
  };

  // ─── 1. Summary from the same engine as the finance dashboard ───
  // The SQL RPC added the ledger up on its own: it counted refunded rows as platform
  // and teacher income, and subtracted the whole gateway fee a second time. That is
  // how one page ended up showing two different "net platform revenue" figures for the
  // same period. Both screens now go through lib/finance/statement.ts.
  // Reasons the figures below may be short of the truth, handed to the screen.
  const warnings: string[] = [];
  let allLedger: LedgerInput[];
  try {
    allLedger = await pageLedgerRows((a, b) =>
      applyFilters(
        supabaseServer
          .from('financial_ledger')
          .select(LEDGER_COLS)
          .order('created_at', { ascending: true })
          .range(a, b)
      ),
      warnings
    );
  } catch (err) {
    console.error('[admin/financial-ledger] summary load failed:', err instanceof Error ? err.message : String(err));
    return NextResponse.json({ success: false, error: 'فشل في حساب الملخص المالي' }, { status: 500 });
  }

  const [feeInfo, refundInfo] = await Promise.all([
    loadOrderFeeInfo(allLedger.map((r) => r.order_id), warnings),
    loadRefundInfo(allLedger.map((r) => r.id), warnings),
  ]);
  // gateway_id -> provider, so a refunded row's fee follows that gateway's policy
  // (refund-fee-policy.ts) here exactly as it does on the dashboard.
  const providerOf = new Map<string, string>();
  {
    const ids = [...new Set(allLedger.map((r) => r.gateway_id).filter((id): id is string => !!id))];
    if (ids.length > 0) {
      const { data: gws } = await supabaseServer.from('payment_gateways').select('id, provider').in('id', ids);
      for (const g of (gws ?? []) as Array<{ id: string; provider: string | null }>) {
        if (g.provider) providerOf.set(g.id, g.provider);
      }
    }
  }
  const classified = classifyLedgerRows(allLedger, feeInfo, allLedger, refundInfo, providerOf);
  const totals = summarize(classified, 0);

  const summary: SummaryMeta = {
    // total_gross is recomputed below from subscription_total (base price × count, no fees).
    total_gross: fromCents(totals.courseRevenueC).toFixed(2),
    total_platform_share: fromCents(totals.platformGrossC).toFixed(2),
    total_teacher_share: fromCents(totals.teachersC).toFixed(2),
    total_gateway_fees: fromCents(totals.feesC).toFixed(2),
    // Platform income after the gateway fees it bore on refunded orders: the same figure
    // the dashboard shows, before platform expenses.
    net_platform_revenue: fromCents(totals.platformGrossC - totals.refundFeesC).toFixed(2),
    transaction_count: classified.length,
    unique_students: totals.uniqueStudents,
    active_subscriptions: 0,
    successful_count: totals.paidCount,
    avg_student_revenue: '0',
    avg_transaction_value: '0',
  };

  // Display derivation (v217): on-top gateway fees are stored inside
  // platform_share (v209) with gateway_fee = 0. For the table we move them out
  // per order: the gateway-fee column shows them and the platform share keeps
  // only the commission. No data changes — derived from order_fees at read time.
  const allIds: string[] = [];
  for (let pg = 0; pg < 50; pg++) {
    const idQ = applyFilters(
      supabaseServer.from('financial_ledger').select('order_id').range(pg * 1000, pg * 1000 + 999)
    );
    const { data: idRows } = await idQ;
    const batch = (idRows ?? []) as Array<{ order_id: string | null }>;
    for (const r of batch) if (r.order_id) allIds.push(r.order_id);
    if (batch.length < 1000) break;
  }
  const onTopAll = await fetchOnTopGatewayFees(allIds);


  const countStatus = (want: string) => allLedger.filter((r) => r.status === want).length;
  const status_breakdown: StatusBreakdown = {
    paid: countStatus('paid'),
    settled: countStatus('settled'),
    refunded: countStatus('refunded'),
    reversed: countStatus('reversed'),
    pending: countStatus('pending'),
    failed: countStatus('failed'),
  };

  // v110: Compute new fields via additional queries
  // 1. unique_students + subscription_total from ledger rows
  let ledgerExtraQuery = supabaseServer
    .from('financial_ledger')
    .select('student_id, subscription_total, gross_amount');
  ledgerExtraQuery = applyFilters(ledgerExtraQuery) as typeof ledgerExtraQuery;
  const { data: ledgerExtra, error: ledgerExtraErr } = await ledgerExtraQuery;
  if (!ledgerExtraErr && ledgerExtra) {
    const rows = ledgerExtra as Array<{ student_id: string; subscription_total: number | null; gross_amount: number | null }>;
    // unique students
    const studentSet = new Set(rows.map((r) => r.student_id).filter(Boolean));
    summary.unique_students = studentSet.size;
    // sum subscription_total (fall back to gross_amount for pre-v88)
    const subTotal = rows.reduce((acc, r) => acc + Number(r.subscription_total ?? r.gross_amount ?? 0), 0);
    // «إجمالي الإيرادات» is what was actually earned: completed refunds in the same window come off
    // it, the same way the teacher's sales card does, so the card and the rows below it reconcile.
    let refundsCents = 0;
    try {
      let rq = supabaseServer.from('refunds').select('amount, created_at, subject_id, teacher_id').eq('status', 'completed');
      for (const [col, { op, value }] of Object.entries(filters)) {
        const realCol = col === 'from_date' || col === 'to_date' ? 'created_at' : col;
        if (realCol !== 'created_at' && realCol !== 'subject_id' && realCol !== 'teacher_id') continue;
        if (op === 'eq') rq = rq.eq(realCol, value);
        else if (op === 'gte') rq = rq.gte(realCol, value);
        else if (op === 'lt') rq = rq.lt(realCol, value);
      }
      const { data: rrows } = await rq.limit(5000);
      refundsCents = ((rrows ?? []) as Array<{ amount: number | null }>)
        .reduce((a, r) => a + Math.round(Number(r.amount ?? 0) * 100), 0);
    } catch { /* keep the gross figure rather than fail the page */ }
    summary.total_gross = ((Math.round(subTotal * 100) - refundsCents) / 100).toFixed(2);
  }

  // 2. active_subscriptions — count ALL approved subject_students (platform-wide)
  try {
    const { count: activeCount, error: activeErr } = await supabaseServer
      .from('subject_students')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'approved')
      .or('current_period_end.is.null,current_period_end.gt.' + new Date().toISOString());
    if (!activeErr && activeCount !== null) {
      summary.active_subscriptions = activeCount;
    }
  } catch (activeErr) {
    console.warn('[admin/financial-ledger] active subscriptions count failed:', activeErr);
  }

  // 3. successful_count + averages
  summary.successful_count = status_breakdown.paid + status_breakdown.settled;
  const platformShareNum = Number(summary.total_platform_share);
  summary.avg_student_revenue = summary.unique_students > 0
    ? (platformShareNum / summary.unique_students).toFixed(2)
    : '0';
  summary.avg_transaction_value = summary.successful_count > 0
    ? (platformShareNum / summary.successful_count).toFixed(2)
    : '0';

  // ─── 2. Total count for pagination (separate query, head-only) ───
  let countQuery = supabaseServer
    .from('financial_ledger')
    .select('id', { count: 'exact', head: true });

  countQuery = applyFilters(countQuery) as typeof countQuery;

  const { count: totalCount, error: countErr } = await countQuery;

  if (countErr) {
    console.error('[admin/financial-ledger] count error:', countErr.message);
    return NextResponse.json(
      { success: false, error: 'فشل في حساب إجمالي السجلات' },
      { status: 500 }
    );
  }

  const total_count = totalCount ?? 0;
  const total_pages = total_count === 0 ? 0 : Math.ceil(total_count / pageSize);

  // ─── 3. Paginated data rows (no nested joins — plain columns only) ───
  const from = (page - 1) * pageSize;
  const to = page * pageSize - 1;

  let dataQuery = supabaseServer
    .from('financial_ledger')
    .select(
      `
      id, order_id, student_id, subject_id, teacher_id, gateway_id,
      currency, gross_amount, platform_share, teacher_share, gateway_fee,
      net_amount, commission_rate, status, created_at, updated_at, provider_payment_id,
      gateway_fee_mode, gateway_order_id
      `
    )
    .order('created_at', { ascending: false })
    .range(from, to);

  dataQuery = applyFilters(dataQuery) as typeof dataQuery;

  const { data: ledgerRows, error: dataErr } = await dataQuery;

  if (dataErr) {
    console.error('[admin/financial-ledger] data error:', dataErr.message);
    return NextResponse.json(
      { success: false, error: 'فشل في جلب بيانات السجل' },
      { status: 500 }
    );
  }

  // ─── 4. Batch lookups: enrich ledger rows with related names ───
  const rows = (ledgerRows ?? []) as any[];

  // Display split per row (on-top gateway fee moves out of platform_share).
  const splitsById = new Map<string, { platform_share: number; gateway_fee: number }>();
  for (const r of rows) {
    splitsById.set(r.id, splitLedgerRowForDisplay(r, onTopAll));
  }
  const splitOf = (r: { id: string }) =>
    splitsById.get(r.id) ?? { platform_share: 0, gateway_fee: 0 };

  // Collect unique IDs (filter out nulls — gateway_id can be null)
  const allUserIds = new Set<string>();
  const studentIds = new Set<string>();
  const teacherIds = new Set<string>();
  const subjectIdsSet = new Set<string>();
  const gatewayIdsSet = new Set<string>();
  // Collect order_ids for payment_order_id lookup (from orders.provider_order_ref)
  const orderIdsForPaymentLookup = new Set<string>();

  for (const r of rows) {
    if (r.student_id) {
      studentIds.add(r.student_id);
      allUserIds.add(r.student_id);
    }
    if (r.teacher_id) {
      teacherIds.add(r.teacher_id);
      allUserIds.add(r.teacher_id);
    }
    if (r.subject_id) subjectIdsSet.add(r.subject_id);
    if (r.gateway_id) gatewayIdsSet.add(r.gateway_id);
    if (r.order_id) orderIdsForPaymentLookup.add(r.order_id);
  }

  // Batch query users (students + teachers in one query)
  const userNameMap = new Map<string, string>();
  const userIdsArray = [...allUserIds];
  if (userIdsArray.length > 0) {
    const { data: users, error: usersErr } = await supabaseServer
      .from('users')
      .select('id, name')
      .in('id', userIdsArray);
    if (!usersErr && users) {
      for (const u of users as any[]) {
        userNameMap.set(u.id, u.name ?? '—');
      }
    }
  }

  // Batch query subjects
  const subjectNameMap = new Map<string, string>();
  const subjectIdsArray = [...subjectIdsSet];
  if (subjectIdsArray.length > 0) {
    const { data: subjects, error: subjectsErr } = await supabaseServer
      .from('subjects')
      .select('id, name')
      .in('id', subjectIdsArray);
    if (!subjectsErr && subjects) {
      for (const s of subjects as any[]) {
        subjectNameMap.set(s.id, s.name ?? '—');
      }
    }
  }

  // Batch query payment_gateways
  const gatewayDisplayNameMap = new Map<string, string>();
  const gatewayProviderMap = new Map<string, string>();
  const gatewayIdsArray = [...gatewayIdsSet];
  if (gatewayIdsArray.length > 0) {
    const { data: gateways, error: gatewaysErr } = await supabaseServer
      .from('payment_gateways')
      .select('id, display_name, provider')
      .in('id', gatewayIdsArray);
    if (!gatewaysErr && gateways) {
      for (const g of gateways as any[]) {
        gatewayDisplayNameMap.set(g.id, g.display_name ?? '—');
        if (g.provider) gatewayProviderMap.set(g.id, g.provider);
      }
    }
  }

  // Batch lookup orders.provider_order_ref — used as the generic
  // "payment_order_id" (gateway-agnostic). For Paymob, this stores
  // the numeric Paymob Order ID after payment initiation. For future
  // gateways (Fawry, etc.), it stores that gateway's Order ID.
  // The UI filters out internal placeholders (order_<UUID>, free_<UUID>,
  // etc.) before displaying — only real gateway Order IDs are shown.
  const paymentOrderIdMap = new Map<string, string>();
  const orderIdsForLookupArray = [...orderIdsForPaymentLookup];
  if (orderIdsForLookupArray.length > 0) {
    const { data: ordersData, error: ordersLookupErr } = await supabaseServer
      .from('orders')
      .select('id, provider_order_ref')
      .in('id', orderIdsForLookupArray);
    if (!ordersLookupErr && ordersData) {
      for (const o of ordersData as any[]) {
        if (o.provider_order_ref) {
          paymentOrderIdMap.set(o.id, o.provider_order_ref);
        }
      }
    }
  }

  // What each gateway actually charged, when we have asked it. The ledger's
  // gateway_fee is our own estimate from the configured rules; the actuals are
  // the provider's own figure, stored per ledger entry by the fee backfill.
  const actualFeeMap = new Map<string, { fee: number | null; vat: number | null; currency: string | null; source: string; fetched_at: string }>();
  const ledgerIdsForFees = rows.map((r) => r.id).filter(Boolean);
  if (ledgerIdsForFees.length > 0) {
    const { data: actuals } = await supabaseServer
      .from('gateway_fee_actuals')
      .select('ledger_id, fee, vat, currency, source, fetched_at')
      .in('ledger_id', ledgerIdsForFees);
    for (const a of (actuals ?? []) as Array<{ ledger_id: string; fee: number | string | null; vat: number | string | null; currency: string | null; source: string; fetched_at: string }>) {
      const fee = a.fee === null ? null : Number(a.fee);
      const vat = a.vat === null ? null : Number(a.vat);
      const total = fee === null ? null : Math.round((fee + (vat ?? 0)) * 100) / 100;
      actualFeeMap.set(a.ledger_id, { fee: total, vat, currency: a.currency, source: a.source, fetched_at: a.fetched_at });
    }
  }

  // ─── 5. Map rows to public shape (enriched with batch lookups) ───
  const data = rows.map((r) => ({
    id: r.id,
    order_id: r.order_id,
    student_id: r.student_id,
    student_name: userNameMap.get(r.student_id) ?? '—',
    teacher_id: r.teacher_id,
    teacher_name: userNameMap.get(r.teacher_id) ?? '—',
    subject_id: r.subject_id,
    subject_name: subjectNameMap.get(r.subject_id) ?? '—',
    gateway_id: r.gateway_id,
    gateway_display_name: r.gateway_id
      ? (gatewayDisplayNameMap.get(r.gateway_id) ?? '—')
      : '—',
    // Generic payment_order_id — sourced from orders.provider_order_ref.
    // For Paymob: the numeric Paymob Order ID (e.g. "625912253").
    // For future gateways (Fawry, etc.): that gateway's Order ID.
    // NULL for orders that haven't initiated payment, free courses,
    // or internal placeholders (order_<UUID>, free_<UUID>, etc.).
    // The UI filters out placeholders before displaying.
    payment_order_id: r.order_id ? (paymentOrderIdMap.get(r.order_id) ?? null) : null,
    // The gateway's own transaction reference, for every gateway — Paymob's
    // numeric id (cart payments store '<txId>:<orderUuid>') and Kashier's
    // 'TX-…'. provider_payment_id itself is never returned; manual and
    // fallback ids are not gateway transactions -> null.
    gateway_txn_id: gatewayTransactionRefFromReference(
      r.gateway_id ? (gatewayProviderMap.get(r.gateway_id) ?? null) : null,
      typeof r.provider_payment_id === 'string' ? r.provider_payment_id : null,
    ),
    currency: r.currency,
    gross_amount: Number(r.gross_amount),
    // The provider's own order id (Kashier's `body.order.orderId`), which is what
    // their dashboard shows; the order uuid is what we sent them.
    gateway_order_id: typeof r.gateway_order_id === 'string' ? r.gateway_order_id : null,
    platform_share: splitOf(r).platform_share,
    teacher_share: Number(r.teacher_share),
    gateway_fee: splitOf(r).gateway_fee,
    // The provider's own fee (fee + its VAT) when the backfill has fetched it,
    // null while the row still carries our estimate only.
    gateway_fee_actual: actualFeeMap.get(r.id) ?? null,
    net_amount: Number(r.net_amount),
    commission_rate: Number(r.commission_rate),
    status: r.status,
    created_at: r.created_at,
    updated_at: r.updated_at,
  }));

  const pagination: PaginationMeta = {
    page,
    page_size: pageSize,
    total_count,
    total_pages,
  };

  return NextResponse.json({
    success: true,
    warnings,
    data,
    pagination,
    summary,
    status_breakdown,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };
