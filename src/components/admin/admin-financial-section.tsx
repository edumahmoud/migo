'use client';

// =====================================================
// AdminFinancialSection — Phase 12
// =====================================================
// Financial Admin Dashboard for the AttenDo LMS.
//
// Critical design properties:
//   - READ-ONLY. No mutation routes are exposed (refund/settle
//     endpoints from Phase 9 exist but are NOT exposed in this UI).
//   - Server-side summary via the `get_financial_summary` SQL RPC,
//     independent of pagination (reflects ALL matching rows).
//   - Server-side validation in the API (UUID, status allowlist,
//     date format, page_size allowlist).
//   - Explicit column list — `payment_id` and `provider_payment_id`
//     are NEVER returned by the API, and this component renders
//     ONLY the safe fields.
//   - Real pagination (no full-ledger load).
//
// UX states:
//   - Loading: skeleton cards + table spinner.
//   - Empty: friendly empty-state with "Clear filters" button.
//   - Error: generic error message + retry (no SQL errors / secrets
//     / stack traces).
//
// Responsive:
//   - Desktop: summary grid (5/6 cards), filters in a row, table.
//   - Mobile: cards 2-col, filters stack vertically, table
//     horizontally scrollable.
// =====================================================

import { GatewayFeeQueueCard } from '@/components/admin/gateway-fee-queue-card';
import { Fragment, useState, useEffect, useCallback, useMemo } from 'react';
import { useRealtimeRefresh } from '@/lib/use-realtime-refresh';
import StatCard from '@/components/shared/stat-card';
import {
  DollarSign,
  TrendingUp,
  Banknote,
  Receipt,
  Users,
  Loader2,
  AlertCircle,
  RefreshCw,
  Filter,
  X,
  Inbox,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  FileDown,
  Calculator,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { useReceiptViewer } from '@/components/shared/receipt-viewer';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { PurchaseDetailDialog } from '@/components/shared/purchase-detail-dialog';
import RefundsList from '@/components/shared/refunds-list';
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
import { toast } from 'sonner';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { FinancialCharts, ChartViewToggle, ChartView } from '@/components/shared/financial-charts';
import type { UserProfile } from '@/lib/types';

// ─── API response types ───
interface LedgerRow {
  id: string;
  order_id: string;
  student_id: string;
  student_name: string;
  teacher_id: string;
  teacher_name: string;
  subject_id: string;
  subject_name: string;
  gateway_id: string | null;
  gateway_display_name: string;
  currency: string;
  gross_amount: number;
  platform_share: number;
  gateway_order_id?: string | null;
  teacher_share: number;
  gateway_fee: number;
  /** The provider's own fee (with its VAT) once the backfill has fetched it. */
  gateway_fee_actual?: { fee: number | null; vat: number | null; currency: string | null; source: string; fetched_at: string } | null;
  net_amount: number;
  commission_rate: number;
  status: 'paid' | 'settled' | 'refunded' | 'reversed' | 'pending' | 'failed' | 'partial';
  created_at: string;
  updated_at: string;
  // Set on aggregated rows (several courses, one gateway transaction).
  _count?: number;
  _canRefund?: boolean;
  // Generic payment_order_id — sourced from orders.provider_order_ref.
  // For Paymob: the numeric Paymob Order ID. For future gateways:
  // that gateway's Order ID. NULL for free/unpaid orders. The UI
  // filters out internal placeholders before displaying.
  payment_order_id?: string | null;
  // Paymob transaction id (null when the payment has no gateway transaction).
  gateway_txn_id?: string | null;
}

interface PaginationMeta {
  page: number;
  page_size: number;
  total_count: number;
  total_pages: number;
}

interface Summary {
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

interface FinancialResponse {
  success: boolean;
  error?: string;
  /** Server-side reasons the totals may be short (capped read, failed fee load). */
  warnings?: string[];
  data?: LedgerRow[];
  pagination?: PaginationMeta;
  summary?: Summary;
  status_breakdown?: StatusBreakdown;
}

// ─── Filter dropdown option sources ───
interface TeacherOption {
  id: string;
  name: string;
}
interface SubjectOption {
  id: string;
  name: string;
  teacher_id: string | null;
}
interface GatewayOption {
  id: string;
  display_name: string;
}

// ─── Status color map ───
const STATUS_COLOR: Record<LedgerRow['status'], string> = {
  paid: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-foreground',
  settled: 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
  refunded: 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-foreground',
  reversed: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  pending: 'bg-slate-100 text-slate-700 dark:bg-slate-900/40 dark:text-slate-300',
  failed: 'bg-red-100 text-red-700 dark:bg-rose-500/15 dark:text-rose-300',
  partial: 'bg-orange-100 text-orange-700 dark:bg-amber-500/15 dark:text-foreground',
};

const STATUS_OPTIONS: Exclude<LedgerRow['status'], 'partial'>[] = [
  'paid',
  'settled',
  'refunded',
  'reversed',
  'pending',
  'failed',
];

const PAGE_SIZE_OPTIONS = [10, 25, 50, 100];

// ─── Component ───
interface AdminFinancialSectionProps {
  profile: UserProfile;
  /** Show only the transactions log (used by the finance dashboard v2, which has its own header and cards). */
  transactionsOnly?: boolean;
}

export default function AdminFinancialSection({ profile: _profile, transactionsOnly = false }: AdminFinancialSectionProps) {
  const { t, direction, locale } = useTranslations();
  const { open: openReceipt, viewer: receiptViewer } = useReceiptViewer();
  const isRTL = direction === 'rtl';

  // ─── Filter state ───
  // Default: last 30 days
  const [filters, setFilters] = useState(() => {
    const today = new Date();
    // The ledger opens on the current month, not a rolling 30-day window.
    // Local date parts, not toISOString: in Cairo that shifts the first of the
    // month back a day and the ledger would open on the previous month.
    const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    return {
      from_date: iso(new Date(today.getFullYear(), today.getMonth(), 1)),
      to_date: iso(today),
      teacher_id: 'all',
      subject_id: 'all',
      gateway_id: 'all',
      status: 'all',
      page: 1,
      page_size: 25,
    };
  });

  // Track if filters have been "applied" (submitted by user). On
  // initial mount, we fetch immediately with defaults. After user
  // edits a filter, we don't fetch until they click Apply OR change
  // pagination.
  const [appliedFilters, setAppliedFilters] = useState(filters);

  // v112: summary view toggle (cards / bar / line)
  const [summaryView, setSummaryView] = useState<ChartView>('cards');

  // v112: transactions log — search + sort + op code column
  const [searchQuery, setSearchQuery] = useState('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  // v113: replace time-only filter (HH:MM) with day/month/year period filter
  const [periodFilter, setPeriodFilter] = useState<'all' | 'day' | 'month' | 'year'>('all');
  const { confirmDialog, confirm } = useConfirmDialog();

  // ─── Data state ───
  const [data, setData] = useState<FinancialResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // ─── Dropdown option sources ───
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [subjects, setSubjects] = useState<SubjectOption[]>([]);
  const [gateways, setGateways] = useState<GatewayOption[]>([]);

  // ─── Fetch dropdown data once on mount ───
  useEffect(() => {
    (async () => {
      try {
        const headers = await getCachedAuthHeaders();
        // Fetch teachers (all users with role='teacher')
        // We use the /api/admin/users endpoint which is admin-only.
        const teachersRes = await fetch('/api/admin/users?role=teacher', { headers });
        const teachersJson = await teachersRes.json();
        if (teachersJson.success && Array.isArray(teachersJson.users)) {
          setTeachers(
            teachersJson.users
              .filter((u: Record<string, unknown>) => u.role === 'teacher')
              .map((u: Record<string, unknown>) => ({
                id: String(u.id),
                name: String(u.name ?? u.email ?? '—'),
              }))
          );
        }

        // Fetch subjects via /api/admin/subjects (if exists) or fall back
        // We use the existing admin data endpoint to get subjects.
        // If the endpoint isn't available, the dropdown stays empty.
        const subjectsRes = await fetch('/api/admin/subjects', { headers });
        if (subjectsRes.ok) {
          const subjectsJson = await subjectsRes.json();
          if (subjectsJson.success && Array.isArray(subjectsJson.subjects)) {
            setSubjects(
              subjectsJson.subjects.map((s: Record<string, unknown>) => ({
                id: String(s.id),
                name: String(s.name ?? '—'),
                teacher_id: (s.teacher_id as string | null) ?? null,
              }))
            );
          }
        }

        // Fetch gateways via /api/admin/payment-gateways
        const gatewaysRes = await fetch('/api/admin/payment-gateways', { headers });
        const gatewaysJson = await gatewaysRes.json();
        if (gatewaysJson.success && Array.isArray(gatewaysJson.gateways)) {
          setGateways(
            gatewaysJson.gateways.map((g: Record<string, unknown>) => ({
              id: String(g.id),
              display_name: String(g.displayName ?? g.display_name ?? '—'),
            }))
          );
        }
      } catch {
        // Dropdown data fetch failed — non-critical. The user can still
        // filter by date / status without teacher/subject/gateway options.
      }
    })();
  }, []);

  // ─── Fetch ledger data when appliedFilters change ───
  const fetchData = useCallback(async (silent = false) => {
    if (!silent) { setLoading(true); setError(null); }
    try {
      const params = new URLSearchParams();
      if (appliedFilters.from_date) params.set('from_date', appliedFilters.from_date);
      if (appliedFilters.to_date) params.set('to_date', appliedFilters.to_date);
      if (appliedFilters.teacher_id !== 'all') params.set('teacher_id', appliedFilters.teacher_id);
      if (appliedFilters.subject_id !== 'all') params.set('subject_id', appliedFilters.subject_id);
      if (appliedFilters.gateway_id !== 'all') params.set('gateway_id', appliedFilters.gateway_id);
      if (appliedFilters.status !== 'all') params.set('status', appliedFilters.status);
      params.set('page', String(appliedFilters.page));
      params.set('page_size', String(appliedFilters.page_size));

      const res = await fetch(
        `/api/admin/financial-ledger?${params.toString()}`,
        { headers: await getCachedAuthHeaders() }
      );
      const json = (await res.json()) as FinancialResponse;
      if (!json.success || !json.summary || !json.pagination) {
        throw new Error(json.error || t('adminFinancial.errors.loadFailed'));
      }
      setData(json);
    } catch (e) {
      setError(e instanceof Error ? e.message : t('adminFinancial.errors.loadFailed'));
    } finally {
      if (!silent) setLoading(false);
    }
  }, [appliedFilters, t]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Live ledger totals: refetch silently when the ledger changes.
  const rtRefetch = useCallback(() => { void fetchData(true); }, [fetchData]);
  useRealtimeRefresh(['financial_ledger'], rtRefetch);

  // ─── Filter actions ───
  const hasActiveFilters = useMemo(() => {
    return (
      filters.teacher_id !== 'all' ||
      filters.subject_id !== 'all' ||
      filters.gateway_id !== 'all' ||
      filters.status !== 'all' ||
      Boolean(filters.from_date) ||
      Boolean(filters.to_date)
    );
  }, [filters]);

  const applyFilters = () => {
    setAppliedFilters({ ...filters, page: 1 });
  };

  const clearFilters = () => {
    const today = new Date();
    const thirtyAgo = new Date();
    thirtyAgo.setDate(today.getDate() - 30);
    const cleared = {
      from_date: thirtyAgo.toISOString().split('T')[0],
      to_date: today.toISOString().split('T')[0],
      teacher_id: 'all',
      subject_id: 'all',
      gateway_id: 'all',
      status: 'all',
      page: 1,
      page_size: filters.page_size,
    };
    setFilters(cleared);
    setAppliedFilters(cleared);
  };

  const goToPage = (newPage: number) => {
    const next = { ...appliedFilters, page: newPage };
    setFilters(next);
    setAppliedFilters(next);
  };

  const changePageSize = (newSize: number) => {
    const next = { ...appliedFilters, page: 1, page_size: newSize };
    setFilters(next);
    setAppliedFilters(next);
  };

  // Refund is done from the purchase dialog, by course.
  const [detailTarget, setDetailTarget] = useState<LedgerRow | null>(null);

  // ─── Format helpers ───
  const formatAmount = (val: string | number, currency = 'EGP') => {
    const n = Number(val) || 0;
    const formatted = n.toLocaleString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return `${formatted} ${currency}`;
  };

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

  // v112: format with date + time (HH:MM)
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

  // v112: operation code — short, monospace, copyable. Distinct from
  // formatOrderId (which slices the order_id). The op code is derived
  // from the LEDGER row's UUID (row.id), not the order UUID — that
  // way one click highlights the row in the financial ledger.
  const formatOpCode = (uuid: string) => {
    if (!uuid || uuid.length < 8) return uuid ?? '—';
    return uuid.slice(0, 8).toUpperCase();
  };
  // "Operation code" column = the gateway's transaction id. Rows without one
  // (cash, manual, fallback) show a dash.
  const txnCode = (row: LedgerRow) => row.gateway_txn_id || '—';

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
  const resolvePaymentOrderId = (row: LedgerRow): string => {
    const raw = row.payment_order_id;
    if (!raw) return '—';
    if (INTERNAL_PREFIXES.some((p) => raw.startsWith(p))) return '—';
    return raw;
  };

  const formatOrderId = (uuid: string) => {
    // Show first 8 chars for readability. NOT a security feature — admin
    // already has access to the full UUID via the API response if needed.
    return uuid?.slice(0, 8) ?? '—';
  };

  const summary = data?.summary;
  const statusBreakdown = data?.status_breakdown;
  const rows = data?.data ?? [];
  const pagination = data?.pagination;
  const totalPages = pagination?.total_pages ?? 0;
  const currentPage = pagination?.page ?? 1;

  // v112: client-side search + sort + time filter on the loaded ledger
  // rows. Server-side filters (date range, teacher, subject, gateway,
  // status, pagination) are still applied via the API. The client-side
  // search filters by op code / order / student / teacher / subject.
  const filteredAndSortedRows = useMemo<LedgerRow[]>(() => {
    let result: LedgerRow[] = rows;
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      result = result.filter((row: LedgerRow) => {
        const opCode = `${formatOpCode(row.id)} ${row.gateway_txn_id ?? ''}`.toLowerCase();
        const order = (row.order_id ?? '').toLowerCase();
        const student = (row.student_name ?? '').toLowerCase();
        const teacher = (row.teacher_name ?? '').toLowerCase();
        const subject = (row.subject_name ?? '').toLowerCase();
        return (
          opCode.includes(q) ||
          order.includes(q) ||
          student.includes(q) ||
          teacher.includes(q) ||
          subject.includes(q)
        );
      });
    }
    // v113: period filter (day/month/year) — replaces the old HH:MM time filter
    if (periodFilter !== 'all') {
      const now = new Date();
      result = result.filter((row: LedgerRow) => {
        try {
          const d = new Date(row.created_at);
          if (periodFilter === 'day') {
            return d.toDateString() === now.toDateString();
          } else if (periodFilter === 'month') {
            return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
          } else if (periodFilter === 'year') {
            return d.getFullYear() === now.getFullYear();
          }
          return true;
        } catch {
          return false;
        }
      });
    }
    // Sort by created_at (desc = newest first by default)
    result = [...result].sort((a: LedgerRow, b: LedgerRow) => {
      const aT = new Date(a.created_at).getTime() || 0;
      const bT = new Date(b.created_at).getTime() || 0;
      return sortDir === 'asc' ? aT - bT : bT - aT;
    });
    // One aggregated row per gateway transaction (same student).
    const groups = new Map<string, LedgerRow[]>();
    const out: LedgerRow[] = [];
    for (const r of result) {
      if (!r.gateway_txn_id) { out.push({ ...r, _count: 1, _canRefund: r.status === 'paid' || r.status === 'settled' }); continue; }
      const k = `${r.gateway_txn_id}|${r.student_id}`;
      const g = groups.get(k);
      if (g) g.push(r); else { groups.set(k, [r]); out.push(null as unknown as LedgerRow); out[out.length - 1] = r; }
    }
    return out.map((r) => {
      if (!r.gateway_txn_id) return r;
      const g = groups.get(`${r.gateway_txn_id}|${r.student_id}`) ?? [r];
      const sum = (f: (x: LedgerRow) => number) => g.reduce((a, x) => a + (Number(f(x)) || 0), 0);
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
        _canRefund: g.some((x) => x.status === 'paid' || x.status === 'settled'),
      } as LedgerRow;
    });
  }, [rows, searchQuery, periodFilter, sortDir]);
  // Grouped by month: a header row carries the month and its totals, and the
  // month buttons move the whole range one month at a time.
  const monthGroups = useMemo(() => {
    const map = new Map<string, { key: string; label: string; rows: LedgerRow[]; gross: number; net: number }>();
    for (const r of filteredAndSortedRows) {
      const d = new Date(r.created_at);
      if (Number.isNaN(d.getTime())) continue;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const g = map.get(key) ?? {
        key,
        label: d.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' }),
        rows: [] as LedgerRow[],
        gross: 0,
        net: 0,
      };
      g.rows.push(r);
      g.gross += Number(r.gross_amount ?? 0);
      g.net += Number(r.net_amount ?? 0);
      map.set(key, g);
    }
    return [...map.values()].sort((a, b) => (sortDir === 'asc' ? a.key.localeCompare(b.key) : b.key.localeCompare(a.key)));
  }, [filteredAndSortedRows, sortDir]);

  const viewedMonth = useMemo(() => new Date(`${appliedFilters.from_date}T00:00:00`), [appliedFilters.from_date]);
  const viewedMonthLabel = Number.isNaN(viewedMonth.getTime())
    ? ''
    : viewedMonth.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
  const isCurrentMonth = !Number.isNaN(viewedMonth.getTime())
    && viewedMonth.getFullYear() === new Date().getFullYear()
    && viewedMonth.getMonth() === new Date().getMonth();

  const shiftMonth = (delta: number) => {
    const base = Number.isNaN(viewedMonth.getTime()) ? new Date() : viewedMonth;
    const first = new Date(base.getFullYear(), base.getMonth() + delta, 1);
    const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    const now = new Date();
    const to = lastDay > now ? now : lastDay;
    const iso = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const next = { ...filters, from_date: iso(first), to_date: iso(to), page: 1 };
    setFilters(next);
    setAppliedFilters(next);
  };


  // Filtered subject options (when teacher is selected, show only that teacher's subjects)
  const filteredSubjects = useMemo(() => {
    if (filters.teacher_id === 'all') return subjects;
    return subjects.filter((s) => s.teacher_id === filters.teacher_id);
  }, [subjects, filters.teacher_id]);

  // ─── Render: Loading (initial) ───
  // transactionsOnly: never flash the overview header/skeleton — the parent
  // dashboard already renders its own header; show only the spinner.
  if (loading && !data) {
    if (transactionsOnly) {
      return (
        <div className="flex items-center justify-center py-12 gap-2" dir={direction}>
          <Loader2 className="h-5 w-5 animate-spin text-sky-500" />
          <span className="text-sm text-muted-foreground">{t('adminFinancial.loading')}</span>
        </div>
      );
    }
    return (
      <div className="space-y-6" dir={direction}>
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
            <DollarSign className="h-6 w-6 text-emerald-600 dark:text-foreground" />
            {t('adminFinancial.title')}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{t('adminFinancial.subtitle')}</p>
        </div>
        <SummarySkeleton />
        <div className="flex items-center justify-center py-12 gap-2">
          <Loader2 className="h-5 w-5 animate-spin text-sky-500" />
          <span className="text-sm text-muted-foreground">{t('adminFinancial.loading')}</span>
        </div>
      </div>
    );
  }

  // ─── Render: Error (initial) ───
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
          <p className="font-semibold text-foreground">{t('adminFinancial.errors.loadFailed')}</p>
          <p className="text-xs text-muted-foreground mt-1">{t('adminFinancial.errors.noSecretsLeaked')}</p>
        </div>
        <Button onClick={() => fetchData()} variant="outline" size="sm">
          <RefreshCw className="h-4 w-4 me-2" />
          {t('adminFinancial.errors.retry')}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6" dir={direction}>
      {!transactionsOnly && (<>
      {/* ─── Header ─── */}
      <div>
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2">
          <DollarSign className="h-6 w-6 text-emerald-600 dark:text-foreground" />
          {t('adminFinancial.title')}
        </h1>
        <p className="text-sm text-muted-foreground mt-1">{t('adminFinancial.subtitle')}</p>
      </div>

      {/* v112: Summary view toggle (cards / bar / line) — toggle between
          the existing card layout and two new chart views (daily
          aggregation of gross_amount + teacher_share + platform_share). */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Receipt className="h-3.5 w-3.5" />
          {t('adminFinancial.viewToggle.label') || 'طريقة العرض'}
        </div>
        <ChartViewToggle view={summaryView} onChange={setSummaryView} />
      </div>

      {/* ─── Summary Cards (only shown when view = 'cards') ─── */}
      {summaryView === 'cards' && summary && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <SummaryCard
            icon={<TrendingUp className="h-5 w-5" />}
            label={t('adminFinancial.summary.totalGross')}
            value={formatAmount(summary.total_gross)}
            primary
            className="row-span-2"
            color="bg-sky-700 text-white"
          />
          <SummaryCard
            icon={<Banknote className="h-5 w-5" />}
            label={t('adminFinancial.summary.platformShare')}
            value={formatAmount(summary.total_platform_share)}
            color="bg-violet-600 text-white"
          />
          <SummaryCard
            icon={<Receipt className="h-5 w-5" />}
            label={t('adminFinancial.summary.transactionCount')}
            value={String(summary.transaction_count)}
            color="bg-rose-500 text-white"
          />
          <SummaryCard
            icon={<Users className="h-5 w-5" />}
            label={t('adminFinancial.summary.activeSubscriptions')}
            value={String(summary.active_subscriptions)}
            color="bg-indigo-600 text-white"
          />
          <SummaryCard
            icon={<Users className="h-5 w-5" />}
            label={t('adminFinancial.summary.uniqueStudents')}
            value={String(summary.unique_students)}
            color="bg-purple-600 text-white"
          />
          <SummaryCard
            icon={<Calculator className="h-5 w-5" />}
            label={t('adminFinancial.summary.avgStudentRevenue')}
            value={formatAmount(summary.avg_student_revenue)}
            color="bg-teal-600 text-white"
          />
          <SummaryCard
            icon={<Calculator className="h-5 w-5" />}
            label={t('adminFinancial.summary.avgTransactionValue')}
            value={formatAmount(summary.avg_transaction_value)}
            color="bg-cyan-600 text-white"
          />
        </div>
      )}

      {/* v112: chart view (when summary view is bar/line) */}
      {summaryView !== 'cards' && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">
              {summaryView === 'bar'
                ? (t('adminFinancial.viewToggle.barChart') || 'رسم الأعمدة')
                : (t('adminFinancial.viewToggle.lineChart') || 'رسم خطي')}
            </CardTitle>
            <CardDescription className="sr-only">
              {t('adminFinancial.subtitle')}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FinancialCharts
              view={summaryView}
              transactions={rows.map((r) => ({
                created_at: r.created_at,
                teacher_share: r.teacher_share,
                platform_share: r.platform_share,
                gross_amount: r.gross_amount,
                currency: r.currency,
              }))}
              currency={t('adminFinancial.currency') || 'EGP'}
              height={320}
              showPlatformData
            />
          </CardContent>
        </Card>
      )}

      </>)}

      {/* v110: Tabbed layout — matches teacher dashboard */}
      <Tabs defaultValue={transactionsOnly ? 'transactions' : 'overview'} className="space-y-6">
        <TabsList className={transactionsOnly ? 'hidden' : 'grid w-full max-w-lg grid-cols-3'}>
          <TabsTrigger value="overview">{t('adminFinancial.tabs.overview')}</TabsTrigger>
          <TabsTrigger value="transactions">{t('adminFinancial.tabs.transactions')}</TabsTrigger>
          <TabsTrigger value="refunds">{t('adminFinancial.tabs.refunds')}</TabsTrigger>
        </TabsList>

        {/* ─── Tab 1: Overview (Status Breakdown + Filters) ─── */}
        <TabsContent value="overview" className="space-y-6">

      {/* ─── Status Breakdown ─── */}
      {statusBreakdown && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">{t('adminFinancial.statusBreakdown.title')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-3 md:grid-cols-6 gap-2 sm:gap-3">
              {STATUS_OPTIONS.map((s) => (
                <div
                  key={s}
                  className="rounded-lg border p-2 sm:p-3 text-center bg-muted/30"
                >
                  <p className="text-xs text-muted-foreground">{t(`adminFinancial.status.${s}`)}</p>
                  <p className="text-lg sm:text-xl font-bold text-foreground">
                    {statusBreakdown[s] ?? 0}
                  </p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ─── Filters ─── */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-muted-foreground" />
              <CardTitle className="text-base">{t('adminFinancial.filters.title')}</CardTitle>
            </div>
            {hasActiveFilters && (
              <Button onClick={clearFilters} variant="ghost" size="sm" className="h-8">
                <X className="h-3.5 w-3.5 me-1" />
                {t('adminFinancial.filters.clear')}
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('adminFinancial.filters.fromDate')}
              </label>
              <Input
                type="date"
                value={filters.from_date}
                onChange={(e) => setFilters((f) => ({ ...f, from_date: e.target.value }))}
                className="h-9"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('adminFinancial.filters.toDate')}
              </label>
              <Input
                type="date"
                value={filters.to_date}
                onChange={(e) => setFilters((f) => ({ ...f, to_date: e.target.value }))}
                className="h-9"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('adminFinancial.filters.teacher')}
              </label>
              <Select
                value={filters.teacher_id}
                onValueChange={(v) =>
                  setFilters((f) => ({ ...f, teacher_id: v, subject_id: 'all' }))
                }
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder={t('adminFinancial.filters.allTeachers')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('adminFinancial.filters.allTeachers')}</SelectItem>
                  {teachers.map((tch) => (
                    <SelectItem key={tch.id} value={tch.id}>
                      {tch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('adminFinancial.filters.subject')}
              </label>
              <Select
                value={filters.subject_id}
                onValueChange={(v) => setFilters((f) => ({ ...f, subject_id: v }))}
                disabled={filteredSubjects.length === 0}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder={t('adminFinancial.filters.allSubjects')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('adminFinancial.filters.allSubjects')}</SelectItem>
                  {filteredSubjects.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('adminFinancial.filters.gateway')}
              </label>
              <Select
                value={filters.gateway_id}
                onValueChange={(v) => setFilters((f) => ({ ...f, gateway_id: v }))}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder={t('adminFinancial.filters.allGateways')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('adminFinancial.filters.allGateways')}</SelectItem>
                  {gateways.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.display_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">
                {t('adminFinancial.filters.status')}
              </label>
              <Select
                value={filters.status}
                onValueChange={(v) => setFilters((f) => ({ ...f, status: v }))}
              >
                <SelectTrigger className="h-9">
                  <SelectValue placeholder={t('adminFinancial.filters.allStatuses')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('adminFinancial.filters.allStatuses')}</SelectItem>
                  {STATUS_OPTIONS.map((s) => (
                    <SelectItem key={s} value={s}>
                      {t(`adminFinancial.status.${s}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-end gap-2">
              <Button onClick={applyFilters} size="sm" className="h-9 flex-1">
                {t('adminFinancial.filters.apply')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
        </TabsContent>

        {/* ─── Tab 2: Transactions (سجل العمليات) ─── */}
        <TabsContent value="transactions" className="space-y-6">

      <GatewayFeeQueueCard />

      {/* ─── Ledger Table ─── */}
      <Card>
        <CardHeader className="pb-3">
          {/* v112: header row with title + filtered count badge */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base">
                {t('adminFinancial.table.title')}
              </CardTitle>
              {pagination && (
                <span className="text-xs text-muted-foreground">
                  {t('adminFinancial.pagination.showing', {
                    from: (currentPage - 1) * pagination.page_size + 1,
                    to: Math.min(currentPage * pagination.page_size, pagination.total_count),
                    total: pagination.total_count,
                  })}
                </span>
              )}
            </div>
            {/* v112: Search field + time filter + sort toggle */}
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative flex-1 min-w-[200px] max-w-md">
                <Search className="absolute top-1/2 -translate-y-1/2 start-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <Input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={t('adminFinancial.search.placeholder') || 'ابحث برقم العملية أو رقم الطلب أو الطالب...'}
                  className="h-9 ps-8"
                  aria-label={t('adminFinancial.search.label') || 'بحث'}
                />
              </div>
              {/* v113: period filter (day/month/year) — replaces HH:MM time filter */}
              <Select
                value={periodFilter}
                onValueChange={(v) => setPeriodFilter(v as 'all' | 'day' | 'month' | 'year')}
              >
                <SelectTrigger className="w-32 h-9">
                  <SelectValue placeholder={t('adminFinancial.period.all')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('adminFinancial.period.all')}</SelectItem>
                  <SelectItem value="day">{t('adminFinancial.period.day')}</SelectItem>
                  <SelectItem value="month">{t('adminFinancial.period.month')}</SelectItem>
                  <SelectItem value="year">{t('adminFinancial.period.year')}</SelectItem>
                </SelectContent>
              </Select>
              <Button
                variant="outline"
                size="sm"
                className="h-9 gap-1"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                title={sortDir === 'asc'
                  ? (t('adminFinancial.sort.asc') || 'تصاعدي')
                  : (t('adminFinancial.sort.desc') || 'تنازلي')}
              >
                {sortDir === 'asc'
                  ? <ArrowUp className="h-3.5 w-3.5" />
                  : <ArrowDown className="h-3.5 w-3.5" />}
                <ArrowUpDown className="h-3 w-3 opacity-50" />
                <span className="text-xs">
                  {sortDir === 'asc'
                    ? (t('adminFinancial.sort.asc') || 'تصاعدي')
                    : (t('adminFinancial.sort.desc') || 'تنازلي')}
                </span>
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading && (
            <div className="flex items-center justify-center py-12 gap-2">
              <Loader2 className="h-5 w-5 animate-spin text-sky-500" />
              <span className="text-sm text-muted-foreground">{t('adminFinancial.loading')}</span>
            </div>
          )}

          {!loading && rows.length === 0 && (
            <div className="flex flex-col items-center justify-center py-16 gap-3 text-center">
              <div className="rounded-full bg-muted p-4">
                <Inbox className="h-8 w-8 text-muted-foreground" />
              </div>
              <p className="text-sm text-muted-foreground max-w-md">
                {t('adminFinancial.table.empty')}
              </p>
              <Button onClick={clearFilters} variant="outline" size="sm">
                {t('adminFinancial.filters.clear')}
              </Button>
            </div>
          )}

          {/* v112: empty filtered results state — when rows exist but
              the search/time filter excluded them all */}
          {!loading && rows.length > 0 && filteredAndSortedRows.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 gap-2 text-center">
              <Search className="h-6 w-6 text-muted-foreground opacity-50" />
              <p className="text-sm text-muted-foreground">
                {t('adminFinancial.search.noResults')}
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() => { setSearchQuery(''); setPeriodFilter('all'); }}
              >
                {t('adminFinancial.search.clear')}
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
            <div className="flex items-center gap-1">
              <Button variant="outline" size="sm" className="h-8 px-2" onClick={() => shiftMonth(-1)} aria-label="الشهر السابق">
                <ChevronRight className="h-4 w-4" />
              </Button>
              <span className="min-w-[7.5rem] text-center text-sm font-semibold text-foreground">{viewedMonthLabel}</span>
              <Button variant="outline" size="sm" className="h-8 px-2" onClick={() => shiftMonth(1)} disabled={isCurrentMonth} aria-label="الشهر التالي">
                <ChevronLeft className="h-4 w-4" />
              </Button>
            </div>
            <span className="text-xs text-muted-foreground">{filteredAndSortedRows.length} عملية في المدى المحدد</span>
          </div>

          {!loading && filteredAndSortedRows.length > 0 && (
            <>
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {/* v112: op code column (NEW) */}
                      <TableHead>{t('adminFinancial.table.opCode') || 'رمز العملية'}</TableHead>
                      {/* Generic payment_order_id column — sourced from
                          orders.provider_order_ref. Shows the gateway's
                          Order ID (Paymob, Fawry, etc.) next to the
                          operation code. */}
                      <TableHead>{t('adminFinancial.table.order')}</TableHead>
                      {/* v112: date column header with sort toggle */}
                      <TableHead>
                        <button
                          type="button"
                          onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                          title={sortDir === 'asc'
                            ? (t('adminFinancial.sort.desc') || 'تنازلي')
                            : (t('adminFinancial.sort.asc') || 'تصاعدي')}
                        >
                          {t('adminFinancial.table.date') || 'التاريخ'}
                          {sortDir === 'asc'
                            ? <ArrowUp className="h-3 w-3" />
                            : <ArrowDown className="h-3 w-3" />}
                        </button>
                      </TableHead>
                      {/* v113: removed 'order' column per user request */}
                      <TableHead>{t('adminFinancial.table.student')}</TableHead>
                      <TableHead>{t('adminFinancial.table.teacher')}</TableHead>
                      <TableHead>{t('adminFinancial.table.subject')}</TableHead>
                      <TableHead>{t('adminFinancial.table.gateway')}</TableHead>
                      <TableHead className="text-end">{t('adminFinancial.table.gross')}</TableHead>
                      <TableHead className="text-end">{t('adminFinancial.table.platform')}</TableHead>
                      <TableHead className="text-end">{t('adminFinancial.table.teacherShare')}</TableHead>
                      <TableHead className="text-end">{t('adminFinancial.table.gatewayFee')}</TableHead>
                      <TableHead className="text-end">{t('adminFinancial.table.net')}</TableHead>
                      <TableHead>{t('adminFinancial.table.status')}</TableHead>
                      <TableHead className="text-center">{t('adminFinancial.table.action')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {monthGroups.map((g) => (
                      <Fragment key={g.key}>
                        <TableRow className="bg-muted/60 hover:bg-muted/60">
                          <TableCell colSpan={14} className="py-2">
                            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
                              <span className="font-semibold text-foreground">{g.label}</span>
                              <span className="flex flex-wrap items-center gap-x-3 text-muted-foreground">
                                <span>{g.rows.length} عملية</span>
                                <span>الإجمالي: <span className="tabular-nums" dir="ltr">{formatAmount(g.gross, g.rows[0]?.currency)}</span></span>
                                <span>الصافي: <span className="tabular-nums" dir="ltr">{formatAmount(g.net, g.rows[0]?.currency)}</span></span>
                              </span>
                            </div>
                          </TableCell>
                        </TableRow>
                        {g.rows.map((row) => (
                      <TableRow key={row.id} className="cursor-pointer hover:bg-sky-50/50 dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border" onClick={() => setDetailTarget(row)}>
                        {/* v112: op code cell — short, monospace, copyable.
                            Click copies the SHORT code (1DD8E6E5),
                            NOT the full UUID. The full UUID stays in
                            the title attribute for tooltip/hover. */}
                        <TableCell className="whitespace-nowrap">
                          <code
                            className="font-mono text-xs text-sky-700 dark:text-foreground cursor-pointer hover:underline"
                            title={row.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              const shortCode = txnCode(row);
                              if (shortCode === '—') return;
                              try {
                                navigator.clipboard?.writeText(shortCode);
                                toast.success(t('adminFinancial.copy.opCode', { code: shortCode }));
                              } catch { /* ignore */ }
                            }}
                          >
                            {txnCode(row)}
                          </code>
                        </TableCell>
                        {/* payment_order_id cell — shows the gateway's
                            Order ID (Paymob, Fawry, etc.) when available.
                            Internal placeholders (order_<UUID>, free_<UUID>,
                            etc.) are filtered out — "—" is shown instead. */}
                        <TableCell className="whitespace-nowrap text-xs font-mono">
                          {(() => {
                            const orderId = resolvePaymentOrderId(row);
                            return orderId === '—'
                              ? <span className="text-muted-foreground">—</span>
                              : (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    try {
                                      navigator.clipboard?.writeText(orderId);
                                      toast.success(t('adminFinancial.copy.orderId', { order: orderId }));
                                    } catch { /* ignore */ }
                                  }}
                                  className="text-sky-700 dark:text-foreground hover:underline cursor-pointer"
                                  title={t('adminFinancial.copy.title')}
                                >
                                  {orderId}
                                </button>
                              );
                          })()}
                          {row.gateway_order_id ? (
                            <div className="text-[10px] text-muted-foreground" dir="ltr" title={t('adminFinancial.gatewayOrder')}>
                              {row.gateway_order_id}
                            </div>
                          ) : null}
                        </TableCell>
                        {/* v112: date+time cell (was date-only) */}
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground" dir="ltr">
                          <div className="flex flex-col">
                            <span>{formatDate(row.created_at)}</span>
                            <span className="text-[10px] opacity-70">{formatTime(row.created_at)}</span>
                          </div>
                        </TableCell>
                        {/* v113: removed order_id cell per user request */}
                        <TableCell className="font-medium">{row.student_name}</TableCell>
                        <TableCell className="text-sm">{row.teacher_name}</TableCell>
                        <TableCell className="text-sm">{row.subject_name}{(row._count ?? 1) > 1 ? <span className="ms-1 text-[10px] text-muted-foreground">({row._count})</span> : null}</TableCell>
                        <TableCell className="text-sm">{row.gateway_display_name}</TableCell>
                        <TableCell className="text-end font-semibold whitespace-nowrap">
                          {formatAmount(row.gross_amount, row.currency)}
                        </TableCell>
                        <TableCell className="text-end text-muted-foreground whitespace-nowrap">
                          {formatAmount(row.platform_share, row.currency)}
                        </TableCell>
                        <TableCell className="text-end text-emerald-700 dark:text-foreground whitespace-nowrap">
                          {formatAmount(row.teacher_share, row.currency)}
                        </TableCell>
                        <TableCell className="text-end text-muted-foreground whitespace-nowrap">
                          {row.gateway_fee_actual && row.gateway_fee_actual.fee !== null ? (
                            <div className="flex flex-col items-end leading-tight">
                              <span className="font-medium text-foreground">{formatAmount(row.gateway_fee_actual.fee, row.gateway_fee_actual.currency ?? row.currency)}</span>
                              <span className="text-[10px] opacity-70" title={`${t('adminFinancial.table.feeEstimate')}: ${formatAmount(row.gateway_fee, row.currency)}`}>
                                {t('adminFinancial.table.feeActual')}
                              </span>
                            </div>
                          ) : (
                            <div className="flex flex-col items-end leading-tight">
                              <span>{formatAmount(row.gateway_fee, row.currency)}</span>
                              <span className="text-[10px] opacity-70">{t('adminFinancial.table.feeEstimate')}</span>
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-end whitespace-nowrap">
                          {formatAmount(row.net_amount, row.currency)}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="secondary"
                            className={`whitespace-nowrap ${STATUS_COLOR[row.status]}`}
                          >
                            {t(`adminFinancial.status.${row.status}`)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-center">
                          <div className="flex items-center gap-1 justify-center">
                              {/* G5 — download PDF receipt */}
                              <button
                                type="button"
                                onClick={() => openReceipt(`/api/admin/financial-ledger/${row.id}/receipt`, locale === 'en' ? 'en' : 'ar')}
                                className="inline-flex items-center gap-1 h-7 px-2 text-xs text-sky-700 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 rounded-md"
                                title={t('adminFinancial.receipt.downloadTitle')}
                              >
                                <FileDown className="h-3 w-3" />
                                PDF
                              </button>
                          </div>
                        </TableCell>
                      </TableRow>
                        ))}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* ─── Pagination ─── */}
              {pagination && pagination.total_count > 0 && (
                <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-3 border-t">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-muted-foreground">{t('adminFinancial.pagination.pageSize')}</span>
                    <Select
                      value={String(pagination.page_size)}
                      onValueChange={(v) => changePageSize(Number(v))}
                    >
                      <SelectTrigger className="h-7 w-20 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PAGE_SIZE_OPTIONS.map((s) => (
                          <SelectItem key={s} value={String(s)}>
                            {s}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      onClick={() => goToPage(Math.max(1, currentPage - 1))}
                      disabled={currentPage <= 1}
                      variant="outline"
                      size="sm"
                      className="h-8"
                    >
                      {isRTL ? (
                        <ChevronRight className="h-4 w-4" />
                      ) : (
                        <ChevronLeft className="h-4 w-4" />
                      )}
                      <span className="ms-1 hidden sm:inline">
                        {t('adminFinancial.pagination.previous')}
                      </span>
                    </Button>
                    <span className="text-xs text-muted-foreground px-2">
                      {t('adminFinancial.pagination.pageOf', {
                        current: currentPage,
                        total: Math.max(1, totalPages),
                      })}
                    </span>
                    <Button
                      onClick={() => goToPage(Math.min(totalPages, currentPage + 1))}
                      disabled={currentPage >= totalPages}
                      variant="outline"
                      size="sm"
                      className="h-8"
                    >
                      <span className="me-1 hidden sm:inline">
                        {t('adminFinancial.pagination.next')}
                      </span>
                      {isRTL ? (
                        <ChevronLeft className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}

          {(data?.warnings?.length ?? 0) > 0 && (
            <div className="border-t border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 p-3">
              <p className="text-xs font-bold text-amber-800 dark:text-amber-200">{t('financial.warnings.incompleteTitle')}</p>
              {(data?.warnings ?? []).map((w) => (
                <p key={w} className="text-xs text-amber-700 dark:text-foreground break-words">{t(`financial.warnings.${w}`)}</p>
              ))}
            </div>
          )}

          {/* Inline error with previous data still visible */}
          {error && data && (
            <div className="border-t border-amber-200 dark:border-amber-500/30 bg-amber-50 dark:bg-amber-500/15 p-3 flex items-center justify-between gap-2">
              <p className="text-xs text-amber-700 dark:text-foreground flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5" />
                {error}
              </p>
              <Button onClick={() => fetchData()} variant="ghost" size="sm" className="h-7 text-xs">
                <RefreshCw className="h-3 w-3 me-1" />
                {t('adminFinancial.errors.retry')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
        </TabsContent>
      <TabsContent value="refunds" className="space-y-6">
          <RefundsList role="admin" />
        </TabsContent>
      </Tabs>
      {confirmDialog}
      <PurchaseDetailDialog
        open={!!detailTarget}
        onClose={() => setDetailTarget(null)}
        purchase={detailTarget ? { txn: detailTarget.gateway_txn_id, ledgerId: detailTarget.id } : null}
        role="admin"
        canRefund
        onChanged={() => { void fetchData(); }}
      />
      {receiptViewer}
    </div>
  );
}

// ─── Sub-components ───
function SummaryCard({
  icon,
  label,
  value,
  primary,
  negative,
  className,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  /** Kept so existing call sites compile; the colour per card is gone. */
  color?: string;
  /** The one figure the screen is about. */
  primary?: boolean;
  negative?: boolean;
  className?: string;
}) {
  return (
    <StatCard
      icon={icon}
      label={label}
      value={value}
      primary={primary}
      tone={negative ? 'negative' : 'default'}
      className={className}
    />
  );
}

function SummarySkeleton() {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3 sm:gap-4">
      {Array.from({ length: 6 }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border bg-muted/40 animate-pulse h-24"
          aria-hidden
        />
      ))}
    </div>
  );
}