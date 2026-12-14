'use client';

// =====================================================
// TeacherFinancialSection — Phase 10
// =====================================================
// Displays the authenticated teacher's financial data sourced
// EXCLUSIVELY from `financial_ledger` (snapshotted values).
//
// Critical security property:
//   - teacher_id is taken from the server-side session by the API.
//   - The frontend CANNOT override teacher_id via query params, body, or headers.
//   - The frontend has NO mutate buttons (no edit/delete/create) — read-only UI.
//   - All amounts are rendered as received; never recomputed client-side.
//
// Historical integrity:
//   - Refunds/reversals/status changes do NOT change gross_amount, teacher_share,
//     or platform_share (the dashboard displays whatever the ledger snapshot has).
//   - The teacher changing commission rates, subject teacher, or gateway in the
//     future will not retroactively change rows in this view — they are snapshots.
// =====================================================

import { PurchaseDetailDialog } from '@/components/shared/purchase-detail-dialog';
import TeacherStatementCard from '@/components/teacher/teacher-statement-card';
import TeacherMonthlyRefundsCard from '@/components/teacher/teacher-monthly-refunds-card';
import TeacherFinanceFilters from '@/components/teacher/teacher-finance-filters';
import SectionSkeleton from '@/components/shared/section-skeleton';
import RefundsList from '@/components/shared/refunds-list';
import RefundRequestsCard from '@/components/admin/refund-requests-card';
import { useState, useEffect, useCallback, useMemo } from 'react';
import { useRealtimeRefresh } from '@/lib/use-realtime-refresh';
import { motion } from 'framer-motion';
import StatCard from '@/components/shared/stat-card';
import SalesSparkline from '@/components/teacher/sales-sparkline';
import { buildSalesSeries, hasTrend, reconcilesWithTotal } from '@/lib/finance/sales-series';
import {
  DollarSign,
  TrendingUp,
  TrendingDown,
  Banknote,
  Receipt,
  Loader2,
  AlertCircle,
  RefreshCw,
  Filter,
  X,
  Inbox,
  Users,
  Calculator,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Gift,
  ChevronLeft,
  Undo2,
} from 'lucide-react';

import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { FinancialCharts, ChartViewToggle, ChartView } from '@/components/shared/financial-charts';
import { cairoMonth, isValidMonth, type MonthlyReconcile } from '@/lib/finance/teacher-monthly';

// ─── Types matching API response shape ───
interface TransactionRow {
  id: string;
  order_id: string;
  subject_id: string;
  subject_name: string;
  student_name: string;
  currency: string;
  gross_amount: number;
  // The base price the total-sales card sums (falls back to gross_amount).
  // Sent so the trend line is built from the same numbers as the figure.
  subscription_total?: number;
  platform_share: number;
  teacher_share: number;
  gateway_fee: number;
  net_amount: number;
  commission_rate: number;
  status: 'paid' | 'refunded' | 'reversed' | 'settled' | 'pending' | 'failed' | 'partial';
  created_at: string;
  _count?: number;
  // Generic payment_order_id — sourced from orders.provider_order_ref.
  // For Paymob: the numeric Paymob Order ID. For future gateways:
  // that gateway's Order ID. NULL for free/unpaid orders. The UI
  // filters out internal placeholders before displaying.
  payment_order_id?: string | null;
  // Real gateway transaction number (digits). Null for cash/manual payments.
  gateway_txn_id?: string | null;
}

interface Summary {
  total_gross: string;
  /** What came back to students in completed refunds, full amount. */
  total_refunds_gross?: string;
  /** Gross sales minus the completed refunds. */
  net_sales?: string;

  total_teacher_share: string;
  total_platform_share: string;
  total_gateway_fee: string;
  transaction_count: number;
  active_subscriptions: number;
  free_subscriptions: number;
  unique_students: number;
  avg_net_income: string;
  successful_count: number;
  avg_transaction_value: string;
  settled_count: number;
  paid_count: number;
  refunded_count: number;
  reversed_count: number;
  pending_count: number;
  failed_count: number;
  // v113: teacher's current per-teacher commission rate (null = global).
  // resolved_commission_rate = per-teacher rate OR global fallback.
  commission_rate?: number | null;
  resolved_commission_rate?: number;
  // v230: completed refunds inside the same filter window, and the net that
  // remains after deducting the teacher's part of them.
  total_refunds?: string;
  refund_count?: number;
  net_teacher_share?: string;
  avg_net_per_student?: string;
  avg_sale_price?: string;
}

interface SubjectFilter {
  subject_id: string;
  subject_name: string;
}

interface RevenueResponse {
  success: boolean;
  error?: string;
  summary?: Summary;
  transactions?: TransactionRow[];
  subjects?: SubjectFilter[];
  filters?: {
    date_from: string | null;
    date_to: string | null;
    subject_id: string | null;
    status: string | null;
  };
}

// ─── Status color map ───
// We intentionally do NOT invent new statuses — only the 6 the DB CHECK allows.
const STATUS_COLOR: Record<TransactionRow['status'], string> = {
  paid: 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground',
  settled: 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
  refunded: 'bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground',
  reversed: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  pending: 'bg-slate-100 text-slate-700 dark:bg-slate-900/40 dark:text-slate-300',
  failed: 'bg-red-100 text-red-700 dark:bg-rose-500/15 dark:text-rose-300',
  partial: 'bg-orange-100 text-orange-700 dark:bg-white/10 dark:text-foreground',
};

const STATUS_OPTIONS: TransactionRow['status'][] = [
  'paid',
  'refunded',
  'reversed',
  'settled',
  'pending',
  'failed',
];

// ─── Component ───
export default function TeacherFinancialSection() {
  const { t, direction } = useTranslations();
  const isRTL = direction === 'rtl';

  // Filter state — never includes teacher_id (server-enforced)
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');


  // v112: summary view toggle (cards / bar / line)
  const [summaryView, setSummaryView] = useState<ChartView>('cards');

  // v112: transactions log — search + sort + op code column
  const [searchQuery, setSearchQuery] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  // v113: replace time-only filter (HH:MM) with day/month/year period filter
  const [periodFilter, setPeriodFilter] = useState<'all' | 'day' | 'month' | 'year'>('all');

  // Data state
  const [data, setData] = useState<RevenueResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // v230: monthly refunds card — one Cairo calendar month, display only.
  // The cards above sum every ledger row (refunds included), so this is the
  // other half of the picture: what came back, and the net that remains.
  const [month, setMonth] = useState<string>(() => cairoMonth());
  const [monthly, setMonthly] = useState<MonthlyReconcile | null>(null);
  const [openDebits, setOpenDebits] = useState(0);
  const [monthlyLoading, setMonthlyLoading] = useState(true);

  // ─── Fetch data ───
  // Re-fetches whenever any filter changes. The teacher_id is appended
  // implicitly by the server (from session) — never sent from client.
  const fetchData = useCallback(async (silent = false) => {
    if (!silent) { setLoading(true); setError(null); }
    try {
      const params = new URLSearchParams();
      if (dateFrom) params.set('date_from', dateFrom);
      if (dateTo) params.set('date_to', dateTo);
      if (subjectFilter !== 'all') params.set('subject_id', subjectFilter);
      if (statusFilter !== 'all') params.set('status', statusFilter);

      const res = await fetch(
        `/api/teacher/revenue?${params.toString()}`,
        { headers: await getCachedAuthHeaders() }
      );
      const json = (await res.json()) as RevenueResponse;
      if (!json.success || !json.summary) {
        throw new Error(json.error || t('financial.errors.loadFailed'));
      }
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('financial.errors.loadFailed'));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [dateFrom, dateTo, subjectFilter, statusFilter, t]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // ─── Fetch the month's reconciliation ───
  const fetchMonthly = useCallback(async (silent = false) => {
    if (!silent) setMonthlyLoading(true);
    try {
      const res = await fetch(
        `/api/teacher/monthly-summary?month=${encodeURIComponent(month)}`,
        { headers: await getCachedAuthHeaders() }
      );
      const json = await res.json() as { success?: boolean; monthly?: MonthlyReconcile; open_debits?: number };
      if (json.success && json.monthly) setMonthly(json.monthly);
      if (json.success) setOpenDebits(Number(json.open_debits ?? 0));
    } catch {
      // Non-fatal: the card simply keeps its last numbers.
    } finally {
      if (!silent) setMonthlyLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void fetchMonthly();
  }, [fetchMonthly]);

  // Live revenue cards: refetch silently when the money tables change.
  const rtRefetch = useCallback(() => { void fetchData(true); void fetchMonthly(true); }, [fetchData, fetchMonthly]);
  useRealtimeRefresh(['financial_ledger', 'orders', 'payments', 'refunds'], rtRefetch);

  // Last 12 months for the card's selector, newest first.
  const monthOptions = useMemo(() => {
    const out: { value: string; label: string }[] = [];
    const [y0, m0] = cairoMonth().split('-').map(Number);
    for (let i = 0; i < 12; i += 1) {
      const d = new Date(Date.UTC(y0, m0 - 1 - i, 1));
      const value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      out.push({
        value,
        label: new Intl.DateTimeFormat(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
          month: 'long',
          year: 'numeric',
          timeZone: 'UTC',
        }).format(d),
      });
    }
    return out;
  }, [isRTL]);

  // ─── Filter active state ───
  const hasActiveFilters = useMemo(
    () => Boolean(dateFrom || dateTo || subjectFilter !== 'all' || statusFilter !== 'all'),
    [dateFrom, dateTo, subjectFilter, statusFilter]
  );

  const activeFilterCount = [dateFrom, dateTo, subjectFilter !== 'all', statusFilter !== 'all']
    .filter(Boolean).length;

  const clearFilters = () => {
    setDateFrom('');
    setDateTo('');
    setSubjectFilter('all');
    setStatusFilter('all');
  };

  // ─── Format helpers ───
  const formatNumber = (val: string | number) => {
    const n = Number(val) || 0;
    // Format with 2 decimals and thousands separator.
    return n.toLocaleString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };
  const formatAmount = (val: string | number, currency = 'EGP') => `${formatNumber(val)} ${t('financial.currency')}`;

  const formatDate = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return '—';
    }
  };

  // v112: format the timestamp with BOTH date + time
  const formatDateTime = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      return '—';
    }
  };

  // v112: format JUST the time (HH:MM)
  const formatTime = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    } catch {
      return '—';
    }
  };

  // v112: derive a short operation code from the transaction's UUID.
  // Uses the FIRST 8 chars of the UUID uppercased — short + unique enough
  // for visual identification. The full UUID is still in tx.id for DB lookups.
  const formatOpCode = (uuid: string) => {
    if (!uuid || uuid.length < 8) return uuid ?? '—';
    return uuid.slice(0, 8).toUpperCase();
  };
  // What the teacher sees as the operation number: the gateway transaction number
  // when there is one, else the short internal code (cash / manual activation).
  const displayCode = (tx: TransactionRow) => tx.gateway_txn_id || formatOpCode(tx.id);

  // payment_order_id validation — returns the real gateway Order ID
  // when the value is NOT an internal placeholder.
  //
  // Internal placeholders (created by the system, NOT by the gateway):
  //   "order_<UUID>"    — initial state at checkout, before payment
  //   "free_<UUID>"     — free course
  //   "manual_<UUID>"   — manual activation by teacher
  //   "force_<UUID>"    — force-activation by admin
  //   "backfill_<id>"   — backfilled by admin
  //   "verify_<id>"     — verify-fallback path
  //   "gateway_<UUID>"  — fallback when gateway didn't return a reference
  //
  // Real gateway Order IDs (created by the gateway):
  //   Paymob: numeric like "625912253"
  //   Fawry (future): alphanumeric
  //   Any other gateway (future): that gateway's format
  //
  // Rule: if the value doesn't start with any known internal prefix,
  // it's a real gateway Order ID → display it.
  const INTERNAL_PREFIXES = [
    'order_', 'free_', 'manual_', 'force_', 'backfill_', 'verify_', 'gateway_',
    'pi_test_', 'pi_live_', // Paymob Intention IDs — not real Order IDs
  ];
  const resolvePaymentOrderId = (tx: TransactionRow): string => {
    const raw = tx.payment_order_id;
    if (!raw) return '—';
    if (INTERNAL_PREFIXES.some((p) => raw.startsWith(p))) return '—';
    return raw;
  };

  const summary = data?.summary;
  const transactions = data?.transactions ?? [];
  // The trend line inside the total-sales card: the same rows the figure sums,
  // one point per day. Nothing is derived that the ledger does not hold.
  const salesSeries = useMemo(() => buildSalesSeries(data?.transactions), [data?.transactions]);
  const subjectOptions = data?.subjects ?? [];

  // v112: client-side search + sort + time filter on the already-loaded
  // transactions. The server-side filters (date range, subject, status)
  // are still applied via the API. The client-side search is for fast
  // in-page filtering by op code / order / student name.
  const filteredAndSorted = useMemo<TransactionRow[]>(() => {
    let result: TransactionRow[] = transactions;
    // Search filter
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter((tx: TransactionRow) => {
        const opCode = displayCode(tx).toLowerCase();
        const orderId = (tx.order_id ?? '').toLowerCase();
        const student = (tx.student_name ?? '').toLowerCase();
        const subject = (tx.subject_name ?? '').toLowerCase();
        return (
          opCode.includes(q) ||
          orderId.includes(q) ||
          student.includes(q) ||
          subject.includes(q)
        );
      });
    }
    // v113: period filter (day/month/year) — replaces HH:MM time filter
    if (periodFilter !== 'all') {
      const now = new Date();
      result = result.filter((tx: TransactionRow) => {
        try {
          const d = new Date(tx.created_at);
          if (periodFilter === 'day') return d.toDateString() === now.toDateString();
          if (periodFilter === 'month') return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
          if (periodFilter === 'year') return d.getFullYear() === now.getFullYear();
          return true;
        } catch { return false; }
      });
    }
    // Sort by created_at (desc = newest first by default)
    result = [...result].sort((a: TransactionRow, b: TransactionRow) => {
      const aT = new Date(a.created_at).getTime() || 0;
      const bT = new Date(b.created_at).getTime() || 0;
      return sortDir === 'asc' ? aT - bT : bT - aT;
    });
    // One aggregated row per gateway transaction (same student).
    const groups = new Map<string, TransactionRow[]>();
    const firsts: TransactionRow[] = [];
    for (const r of result) {
      if (!r.gateway_txn_id) { firsts.push({ ...r, _count: 1 }); continue; }
      const k = `${r.gateway_txn_id}|${r.student_name}`;
      const g = groups.get(k);
      if (g) g.push(r); else { groups.set(k, [r]); firsts.push(r); }
    }
    return firsts.map((r) => {
      if (!r.gateway_txn_id) return r;
      const g = groups.get(`${r.gateway_txn_id}|${r.student_name}`) ?? [r];
      const sum = (f: (x: TransactionRow) => number) => g.reduce((a, x) => a + (Number(f(x)) || 0), 0);
      const statuses = new Set(g.map((x) => x.status));
      return {
        ...r,
        subject_name: g.map((x) => x.subject_name).join('، '),
        gross_amount: sum((x) => x.gross_amount),
        platform_share: sum((x) => x.platform_share),
        teacher_share: sum((x) => x.teacher_share),
        gateway_fee: sum((x) => x.gateway_fee),
        net_amount: sum((x) => x.net_amount),
        status: statuses.size === 1 ? r.status : 'partial',
        _count: g.length,
      } as TransactionRow;
    });
  }, [transactions, searchQuery, periodFilter, sortDir]);

  const [detailTx, setDetailTx] = useState<TransactionRow | null>(null);
  // Refunds tab: the list of refunds, or the requests students filed.
  const [refundSubTab, setRefundSubTab] = useState<'list' | 'requests'>('list');

  // ─── Loading state ───
  if (loading && !data) {
    return (
      <SectionSkeleton />
    );
  }

  // ─── Error state ───
  if (error && !data) {
    return (
      <div
        className="flex flex-col items-center justify-center py-20 gap-4 text-center"
        dir={direction}
      >
        <div className="rounded-full bg-red-100 dark:bg-rose-500/15 p-3">
          <AlertCircle className="h-6 w-6 text-red-600 dark:text-rose-300" />
        </div>
        <div>
          <p className="font-semibold text-foreground">{t('financial.errors.loadFailed')}</p>
          <p className="text-xs text-muted-foreground mt-1">{error}</p>
        </div>
        <Button onClick={() => fetchData()} variant="outline" size="sm">
          <RefreshCw className="h-4 w-4 me-2" />
          {t('financial.errors.retry')}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6" dir={direction}>
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <DollarSign className="h-6 w-6 text-emerald-600 dark:text-foreground" />
          {t('financial.title')}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">{t('financial.subtitle')}</p>
      </div>

      {/* v110: Tabbed layout — Summary cards in "overview" tab, transactions in "transactions" tab */}
      <Tabs defaultValue="overview" className="space-y-6">
        <TabsList className="grid w-full max-w-lg grid-cols-3">
          <TabsTrigger value="overview">{t('financial.tabs.overview')}</TabsTrigger>
          <TabsTrigger value="transactions">{t('financial.tabs.transactions')}</TabsTrigger>
          <TabsTrigger value="refunds">{t('refunds.title')}</TabsTrigger>
        </TabsList>

        {/* ─── Tab 1: Overview (Summary Cards OR Charts) ─── */}
        <TabsContent value="overview" className="space-y-6">
      {/* v112: Summary view toggle (cards / bar / line) */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Receipt className="h-3.5 w-3.5" />
          {t('financial.viewToggle.label') || 'طريقة العرض'}
        </div>
        <ChartViewToggle view={summaryView} onChange={setSummaryView} />
      </div>

      {/* v112: Conditional render — cards (default) or charts */}
      {summaryView === 'cards' && summary && (
        <div className="grid grid-cols-2 auto-rows-fr gap-3 sm:gap-4 lg:auto-rows-auto lg:grid-cols-4">
          <SummaryCard
            icon={<TrendingUp className="h-5 w-5" />}
            label={t('financial.summary.totalGross')}
            // The figure and its currency stay on one line at every width: the
            // card spans the phone width, so the number is never cut by the card
            // edge and the currency never drops to a line of its own.
            value={
              <span className="whitespace-nowrap sm:whitespace-normal">
                <span dir="ltr">{formatNumber(summary.total_gross)}</span>{' '}
                <span className="text-[0.45em] align-baseline sm:text-[1em]">{t('financial.currency')}</span>
              </span>
            }
            sparkline={
              hasTrend(salesSeries) && reconcilesWithTotal(salesSeries, summary.total_gross) ? (
                <SalesSparkline points={salesSeries} rtl={isRTL} className="h-6 w-full" />
              ) : undefined
            }
            primary
            primaryValueClassName="text-[clamp(2.25rem,3.1vw,3.75rem)]"
            className="col-span-2 lg:col-span-1 lg:row-span-2"
            color="bg-gradient-to-br from-sky-500 to-sky-700 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Undo2 className="h-5 w-5" />}
            label={t('financial.summary.refundsValue')}
            value={
              <span className="whitespace-nowrap sm:whitespace-normal">
                <span dir="ltr">{formatNumber(summary.total_refunds_gross ?? '0')}</span>{' '}
                <span className="text-[0.45em] align-baseline sm:text-[1em]">{t('financial.currency')}</span>
              </span>
            }
            color="bg-rose-600 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<TrendingUp className="h-5 w-5" />}
            label={t('financial.summary.netSales')}
            value={
              <span className="whitespace-nowrap sm:whitespace-normal">
                <span dir="ltr">{formatNumber(summary.net_sales ?? summary.total_gross)}</span>{' '}
                <span className="text-[0.45em] align-baseline sm:text-[1em]">{t('financial.currency')}</span>
              </span>
            }
            sub={Number(summary.total_refunds_gross ?? 0) > 0
              ? t('financial.summary.netSalesHint', { amount: formatNumber(summary.total_refunds_gross ?? '0') })
              : undefined}
            color="bg-sky-700 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Receipt className="h-5 w-5" />}
            label={t('financial.summary.transactions')}
            value={String(summary.transaction_count)}
            sub={(summary.refund_count ?? 0) > 0 ? t('financial.summary.ofWhichRefunded', { count: String(summary.refund_count) }) : undefined}
            color="bg-gradient-to-br from-rose-400 to-rose-500 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Users className="h-5 w-5" />}
            label={t('financial.summary.activeSubscriptions')}
            value={String(summary.active_subscriptions)}
            color="bg-gradient-to-br from-indigo-500 to-indigo-600 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Gift className="h-5 w-5" />}
            label={t('financial.summary.freeSubscriptions')}
            value={String(summary.free_subscriptions ?? 0)}
            color="bg-gradient-to-br from-sky-500 to-sky-600 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Users className="h-5 w-5" />}
            label={t('financial.summary.uniqueStudents')}
            value={String(summary.unique_students)}
            color="bg-gradient-to-br from-purple-500 to-purple-600 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Calculator className="h-5 w-5" />}
            label={t('financial.summary.avgStudentRevenue')}
            value={
              <span className="whitespace-nowrap sm:whitespace-normal">
                <span dir="ltr">{formatNumber(Number(summary.avg_net_per_student ?? summary.avg_net_income))}</span>{' '}
                <span className="text-[0.45em] align-baseline sm:text-[1em]">{t('financial.currency')}</span>
              </span>
            }
            valueClassName="text-xl sm:text-3xl"
            color="bg-gradient-to-br from-teal-500 to-teal-600 text-white"
            iconBg="bg-white/25"
          />
          <SummaryCard
            icon={<Calculator className="h-5 w-5" />}
            label={t('financial.summary.avgTransactionValue')}
            value={
              <span className="whitespace-nowrap sm:whitespace-normal">
                <span dir="ltr">{formatNumber(Number(summary.avg_sale_price ?? summary.avg_transaction_value))}</span>{' '}
                <span className="text-[0.45em] align-baseline sm:text-[1em]">{t('financial.currency')}</span>
              </span>
            }
            valueClassName="text-xl sm:text-3xl"
            color="bg-gradient-to-br from-cyan-500 to-cyan-600 text-white"
            iconBg="bg-white/25"
          />
        </div>
      )}

      {/* v113: Commission rate card — shows the teacher's CURRENT
          commission rate (per-teacher override OR global fallback).
          No "عام" label — shows the resolved rate directly.
          Positioned right after the summary cards grid. */}
      {summary && (
        <div className="rounded-xl border-2 border-violet-200 dark:border-border bg-gradient-to-br from-violet-50/80 to-fuchsia-50/60 p-4 shadow-sm dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-violet-100 dark:bg-white/15 dark:border dark:border-border text-violet-700 dark:text-foreground shrink-0">
              <Receipt className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs text-violet-700/70 dark:text-foreground/60">{t('financial.commissionRate')}</p>
              <p className="text-2xl font-bold font-mono text-violet-900 dark:text-foreground">
                {Number(summary.resolved_commission_rate ?? 0).toFixed(2)}%
              </p>
            </div>
            <div className="text-end shrink-0">
              <p className="text-[10px] text-muted-foreground">{t('financial.platformCommission')}</p>
              <p className="text-[10px] text-muted-foreground">{t('financial.perTransaction')}</p>
            </div>
          </div>
        </div>
      )}


      {/* v234: the filter card and the commission card sit directly under the
          summary, and the filter card opens and closes. */}
      <TeacherFinanceFilters
        dateFrom={dateFrom}
        dateTo={dateTo}
        subjectFilter={subjectFilter}
        statusFilter={statusFilter}
        onDateFrom={setDateFrom}
        onDateTo={setDateTo}
        onSubject={setSubjectFilter}
        onStatus={setStatusFilter}
        subjectOptions={subjectOptions}
        statusOptions={STATUS_OPTIONS}
        hasActiveFilters={hasActiveFilters}
        activeCount={activeFilterCount}
        onClear={clearFilters}
      />

      {summaryView !== 'cards' && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">
              {summaryView === 'bar'
                ? (t('financial.viewToggle.barChart') || 'رسم الأعمدة')
                : (t('financial.viewToggle.lineChart') || 'رسم خطي')}
            </CardTitle>
            <CardDescription className="sr-only">
              {t('financial.subtitle')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FinancialCharts
              view={summaryView}
              transactions={transactions}
              currency={t('financial.currency') || 'EGP'}
              height={320}
              showPlatformData={false}
            />
          </CardContent>
        </Card>
      )}

      {/* v233: monthly statement — the same month row by row (sales, refunds,
          payouts, running balance) with a CSV export. Display only. */}
      <TeacherStatementCard
        month={month}
        monthOptions={monthOptions}
        onMonthChange={(v) => { if (isValidMonth(v)) setMonth(v); }}
      />

        </TabsContent>

        {/* ─── Tab 2: Transactions (العمليات المسجلة) ─── */}
        <TabsContent value="transactions" className="space-y-6">
      {/* Transactions Table — v112: added op code column, search, time,
          sort, total count badge in header */}
      <Card>
        <CardHeader className="pb-3">
          {/* v112: search + total count + sort controls in the header */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base">
                {t('financial.tabs.transactions')}
              </CardTitle>
              <CardDescription className="sr-only">{t('financial.subtitle')}</CardDescription>
            </div>
            {/* v112: Search field — searches op code / order / student / subject */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px] max-w-md">
                <Search className="absolute top-1/2 -translate-y-1/2 start-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('financial.search.placeholder') || 'ابحث برقم العملية أو رقم الطلب أو الطالب...'}
                  className="h-9 ps-8"
                  aria-label={t('financial.search.label') || 'بحث'}
                />
              </div>
              {/* v113: period filter (day/month/year) — replaces HH:MM time filter */}
              <Select
                value={periodFilter}
                onValueChange={(v) => setPeriodFilter(v as 'all' | 'day' | 'month' | 'year')}
              >
                <SelectTrigger className="w-32 h-9">
                  <SelectValue placeholder={t('financial.filters.all')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('financial.filters.all')}</SelectItem>
                  <SelectItem value="day">{t('financial.filters.day')}</SelectItem>
                  <SelectItem value="month">{t('financial.filters.month')}</SelectItem>
                  <SelectItem value="year">{t('financial.filters.year')}</SelectItem>
                </SelectContent>
              </Select>
              {/* v112: sort toggle (asc / desc) */}
              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                title={sortDir === 'asc'
                  ? (t('financial.sort.asc') || 'تصاعدي')
                  : (t('financial.sort.desc') || 'تنازلي')}
              >
                {sortDir === 'asc'
                  ? <ArrowUp className="h-3.5 w-3.5" />
                  : <ArrowDown className="h-3.5 w-3.5" />}
                <ArrowUpDown className="h-3 w-3 opacity-50" />
                <span className="text-xs">
                  {sortDir === 'asc'
                    ? (t('financial.sort.asc') || 'تصاعدي')
                    : (t('financial.sort.desc') || 'تنازلي')}
                </span>
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading && (
            <div className="flex items-center justify-center py-12 gap-2">
              <Loader2 className="h-5 w-5 animate-spin text-sky-500" />
              <span className="text-sm text-muted-foreground">{t('financial.loading')}</span>
            </div>
          )}

          {!loading && transactions.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 gap-3 text-center">
              <div className="rounded-full bg-muted p-4">
                <Inbox className="h-8 w-8 text-muted-foreground" />
              </div>
              <p className="text-sm text-muted-foreground max-w-md">
                {t('financial.table.empty')}
              </p>
            </div>
          )}

          {/* v112: empty filtered results state — when there are transactions
              but the search/time filter excluded them all */}
          {!loading && transactions.length > 0 && filteredAndSorted.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 gap-2 text-center">
              <Search className="h-6 w-6 text-muted-foreground opacity-50" />
              <p className="text-sm text-muted-foreground">
                {t('financial.table.empty') || 'لا توجد نتائج مطابقة للبحث'}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() => { setSearchQuery(''); setPeriodFilter('all'); }}
              >
                {t('financial.clearSearch')}
              </Button>
            </div>
          )}

          {!loading && filteredAndSorted.length > 0 && (
            <>
              {/* Desktop table (md+) */}
              <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {/* v112: op code column (NEW) */}
                      <TableHead>{t('financial.table.opCode') || 'رمز العملية'}</TableHead>
                      {/* Generic payment_order_id column — sourced from
                          orders.provider_order_ref. Shows the gateway's
                          Order ID (Paymob, Fawry, etc.) next to the
                          student's operation code. */}
                      <TableHead>{t('financial.table.orderId')}</TableHead>
                      {/* v112: date column with time included */}
                      <TableHead>
                        <button
                          type="button"
                          onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                          title={sortDir === 'asc'
                            ? (t('financial.sort.desc') || 'تنازلي')
                            : (t('financial.sort.asc') || 'تصاعدي')}
                        >
                          {t('financial.table.date') || 'التاريخ'}
                          {sortDir === 'asc'
                            ? <ArrowUp className="h-3 w-3" />
                            : <ArrowDown className="h-3 w-3" />}
                        </button>
                      </TableHead>
                      <TableHead>{t('financial.table.student')}</TableHead>
                      <TableHead>{t('financial.table.course')}</TableHead>
                      <TableHead className="text-end">{t('financial.table.teacherShare')}</TableHead>
                      <TableHead>{t('financial.table.status')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredAndSorted.map((tx) => (
                      <TableRow key={tx.id} title="تفاصيل العملية" className="cursor-pointer hover:bg-sky-50/50 dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border" onClick={() => setDetailTx(tx)}>
                        {/* v112: op code cell — short, monospace, copyable.
                            Click copies the SHORT code (1DD8E6E5),
                            NOT the full UUID. The full UUID stays in
                            the title attribute for tooltip/hover. */}
                        <TableCell className="whitespace-nowrap">
                          <code
                            className="font-mono text-xs text-sky-700 dark:text-foreground cursor-pointer hover:underline"
                            title={tx.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              const shortCode = displayCode(tx);
                              try {
                                navigator.clipboard?.writeText(shortCode);
                                toast.success(t('financial.opCodeCopied', { code: shortCode }));
                              } catch { /* ignore — clipboard may not be available */ }
                            }}
                          >
                            {displayCode(tx)}
                          </code>
                        </TableCell>
                        {/* payment_order_id cell — shows the gateway's
                            Order ID (Paymob, Fawry, etc.) when available.
                            Internal placeholders (order_<UUID>, free_<UUID>,
                            etc.) are filtered out — "—" is shown instead. */}
                        <TableCell className="whitespace-nowrap text-xs font-mono">
                          {(() => {
                            const orderId = resolvePaymentOrderId(tx);
                            return orderId === '—'
                              ? <span className="text-muted-foreground">—</span>
                              : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    try {
                                      navigator.clipboard?.writeText(orderId);
                                      toast.success(t('financial.orderIdCopied', { id: orderId }));
                                    } catch { /* ignore */ }
                                  }}
                                  className="text-sky-700 dark:text-foreground hover:underline cursor-pointer"
                                  title={t('financial.copyTitle')}
                                >
                                  {orderId}
                                </button>
                              );
                          })()}
                        </TableCell>
                        {/* v112: date+time cell (was date-only) */}
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground" dir="ltr">
                          <div className="flex flex-col">
                            <span>{formatDate(tx.created_at)}</span>
                            <span className="text-[10px] opacity-70">{formatTime(tx.created_at)}</span>
                          </div>
                        </TableCell>
                        <TableCell className="font-medium">{tx.student_name}</TableCell>
                        <TableCell className="text-sm">{tx.subject_name}</TableCell>
                        <TableCell className="text-end text-emerald-700 dark:text-foreground whitespace-nowrap">
                          {formatAmount(tx.teacher_share, tx.currency)}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="secondary"
                            className={`whitespace-nowrap ${STATUS_COLOR[tx.status]}`}
                          >
                            {t(`financial.status.${tx.status}`)}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* Mobile stacked cards (below md) */}
              <div className="md:hidden divide-y">
                {filteredAndSorted.map((tx) => (
                  <motion.div
                    key={tx.id}
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="p-4 space-y-2 cursor-pointer"
                    onClick={() => setDetailTx(tx)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold text-sm truncate">{tx.student_name}</p>
                        <p className="text-xs text-muted-foreground truncate">{tx.subject_name}</p>
                        {/* v112: op code on mobile */}
                        <code className="font-mono text-[10px] text-sky-700 dark:text-foreground mt-0.5 inline-block">
                          {displayCode(tx)}
                        </code>
                      </div>
                      <Badge
                        variant="secondary"
                        className={`shrink-0 ${STATUS_COLOR[tx.status]}`}
                      >
                        {t(`financial.status.${tx.status}`)}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      {/* v112: date + time on mobile */}
                      <span dir="ltr">{formatDateTime(tx.created_at)}</span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 pt-2 border-t border-dashed">
                      <MobileRow label={t('financial.table.teacherShare')} value={formatAmount(tx.teacher_share, tx.currency)} valueClass="text-emerald-700 dark:text-foreground" />
                    </div>
                    <div className="flex items-center justify-end gap-1 pt-1 text-xs font-medium text-sky-700 dark:text-foreground">
                      {(tx._count ?? 1) > 1 ? `${tx._count} مقررات · ` : ''}تفاصيل العملية
                      <ChevronLeft className="h-4 w-4" />
                    </div>
                  </motion.div>
                ))}
              </div>
            </>
          )}

          <PurchaseDetailDialog
            open={!!detailTx}
            onClose={() => setDetailTx(null)}
            purchase={detailTx ? { txn: detailTx.gateway_txn_id, ledgerId: detailTx.id } : null}
            role="teacher"
            canRefund
            onChanged={() => { void fetchData(); }}
          />
          {/* Inline error with previous data still visible */}
          {error && data && (
            <div className="border-t border-amber-200 dark:border-border bg-amber-50 dark:bg-white/10 p-3 flex items-center justify-between gap-2">
              <p className="text-xs text-amber-700 dark:text-foreground flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5" />
                {error}
              </p>
              <Button onClick={() => fetchData()} variant="ghost" size="sm" className="h-7 text-xs">
                <RefreshCw className="h-3 w-3 me-1" />
                {t('financial.errors.retry')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
        </TabsContent>
      <TabsContent value="refunds" className="space-y-6">
          {/* v235: the month reconciliation sits at the top of the refunds tab,
              next to the refunds it explains. */}
          <TeacherMonthlyRefundsCard
            month={month}
            monthOptions={monthOptions}
            onMonthChange={(v) => { if (isValidMonth(v)) setMonth(v); }}
            monthly={monthly}
            loading={monthlyLoading}
            openDebits={openDebits}
          />
          <div className="flex gap-1 rounded-xl bg-muted p-1 w-fit" role="tablist">
            <button role="tab" aria-selected={refundSubTab === 'list'} onClick={() => setRefundSubTab('list')}
              className={`rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors ${refundSubTab === 'list' ? 'bg-sky-700 text-white shadow dark:bg-white/10 dark:border dark:border-border dark:text-foreground' : 'text-muted-foreground hover:bg-background'}`}>
              {t('financeDash.tabRefundsList')}
            </button>
            <button role="tab" aria-selected={refundSubTab === 'requests'} onClick={() => setRefundSubTab('requests')}
              className={`rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors ${refundSubTab === 'requests' ? 'bg-sky-700 text-white shadow dark:bg-sky-700 dark:text-white' : 'text-muted-foreground hover:bg-background'}`}>
              {t('financeDash.tabRefundRequests')}
            </button>
          </div>
          {refundSubTab === 'list' ? <RefundsList role="teacher" /> : <RefundRequestsCard role="teacher" />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

// ─── Sub-components ───

/**
 * Colour of the «مستحقاتي» tile: red when the balance is negative (the gateway
 * fee comes off the next payouts), the usual green otherwise.
 */
export function teacherShareTile(value: number): { negative: boolean; color: string } {
  return value < 0
    ? { negative: true, color: 'bg-gradient-to-br from-rose-500 to-rose-600 text-white' }
    : { negative: false, color: 'bg-gradient-to-br from-emerald-500 to-emerald-600 text-white' };
}

export function SummaryCard({
  icon,
  label,
  value,
  sub,
  primary,
  negative,
  className,
  primaryValueClassName,
  valueClassName,
  sparkline,
}: {
  icon: React.ReactNode;
  label: string;
  /** A string, or a node when the figure and its currency must stay on one line. */
  value: React.ReactNode;
  sub?: string;
  /** Kept so existing call sites compile; the colour per card is gone. */
  color?: string;
  iconBg?: string;
  primary?: boolean;
  negative?: boolean;
  className?: string;
  /** Figure size override for the primary card (phone width). */
  primaryValueClassName?: string;
  /** Figure size override for a secondary card that carries a currency. */
  valueClassName?: string;
  /** A shape under the figure — the primary card's trend line. */
  sparkline?: React.ReactNode;
}) {
  return (
    <StatCard
      icon={icon}
      label={label}
      value={<span dir="ltr">{value}</span>}
      footnote={sub}
      primary={primary}
      primaryValueClassName={primaryValueClassName}
      valueClassName={valueClassName}
      sparkline={sparkline}
      tone={negative ? 'negative' : 'default'}
      className={className}
    />
  );
}

function MobileRow({
  label,
  value,
  valueClass,
}: {
  label: string;
  value: string;
  valueClass?: string;
}) {
  return (
    <div className="space-y-0.5">
      <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`text-sm font-semibold ${valueClass ?? ''}`}>{value}</p>
    </div>
  );
}
