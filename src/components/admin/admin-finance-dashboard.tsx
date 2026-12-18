'use client';

// Finance dashboard v2: income statement, stat cards with averages, extras, trend chart and platform expenses.
// All numbers come from GET /api/admin/finance/overview (server-side, per-order cents), so cards match the statement.

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import StatCardShared from '@/components/shared/stat-card';
import Sparkline from '@/components/shared/sparkline';
import { useRealtimeRefresh } from '@/lib/use-realtime-refresh';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { Banknote, Coins, Gift, GraduationCap, Landmark, Receipt, RotateCcw, TrendingUp, Users, Wallet, AlertTriangle, CheckCircle2, Pencil, Trash2, Plus, Download } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, ComposedChart, Legend, Line, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import AdminFinancialSection from '@/components/admin/admin-financial-section';
import RefundsList from '@/components/shared/refunds-list';
import RefundWindowCard from '@/components/admin/refund-window-card';
import RefundRequestsCard from '@/components/admin/refund-requests-card';
import type { UserProfile } from '@/lib/types';

type Period = 'today' | '7d' | 'month' | 'last_month' | 'year' | 'all' | 'custom';
type Group = 'hour' | 'day' | 'month' | 'year';
type SubTab = 'overview' | 'expenses' | 'transactions' | 'refunds';

interface Overview {
  /** Server-side reasons the figures may be short (capped read, failed fee load). */
  warnings?: string[];
  period: { key: Period; from: string; to: string; prev: { from: string; to: string }; group: Group };
  statement: {
    grossCollected: number; gatewayFees: number; refunds: number; netReceived: number; teachersShare: number; platformGrossIncome: number;
    refundFees: number; expenses: number; netProfit: number; marginPct: number | null; check: { difference: number; ok: boolean }; noGatewayData: { orders: number; gross: number };
    /** The coins rail, stated next to the course book and added to the total at the end. */
    coinRevenue: number; coinFees: number; coinNet: number; totalNetProfit: number;
    /** Delivered top-ups whose fee the gateway has not answered for: the coin fee line is a floor. */
    coinFeesUnread: number;
  };
  /** Coin top-ups in the period: what was delivered, the fee the gateway took, and what is stuck. */
  coins: { gross: number; fees: number; net: number; count: number; missingFees: number; stranded: number; feesUnread: boolean };
  cards: {
    courseRevenue: number; grossCollected: number; teachersShare: number; platformShare: number; gatewayFees: number;
    registeredStudents: number; subscriptions: number; coursesSold: number; uniqueStudents: number;
    freeSubscriptions: number;
    avg: { perOrder: number; perSubscription: number; teacherPerSubscription: number; platformPerSubscription: number; feePerSubscription: number; spendPerStudent: number; subscriptionsPerStudent: number; revenuePerCourse: number };
  };
  extras: {
    refunds: { count: number; amount: number }; pendingPayments: number; failedPayments: number; renewals: number; newSubscriptions: number; activeSubscriptionsNow: number;
    byGateway: Array<{ name: string; count: number; refunded: number; gross: number; fees: number }>;
    byFeeMode: Array<{ mode: string; count: number; refunded: number; gross: number; fees: number }>;
    topTeachers: Array<{ name: string; count: number; revenue: number; teacherShare: number; platformShare: number }>;
    topCourses: Array<{ name: string; count: number; revenue: number; teacherShare: number; platformShare: number }>;
    payouts: { owedToTeachers: number; settledAllTime: number; settledInPeriod: number };
  };
  comparison: Record<'revenue' | 'platformShare' | 'netProfit' | 'subscriptions' | 'coins', { current: number; previous: number; changePct: number | null }>;
  trend: Array<{ key: string; gross: number; teachers: number; platform: number; fees: number; refunds: number; refundFees: number; expenses: number; netProfit: number; platformGross?: number }>;
  /** Counts per bucket, on the same keys as `trend`. */
  countTrend?: Array<{ key: string; subscriptions: number; coursesSold: number; students: number }>;
  marginEvents?: Array<{ t: string; kind: 'paid' | 'refund' | 'expense'; profit: number; margin: number | null }>;
  expenses: { total: number; byCategory: Array<{ category: string; amount: number }>; byGroup: Array<{ key: string; amount: number }> };
}

interface Expense { id: string; title: string; category: string; amount: number | string; expense_date: string; recurrence: 'none' | 'monthly' | 'yearly'; recurrence_end: string | null; note: string | null }

const PERIODS: Period[] = ['today', '7d', 'month', 'last_month', 'year', 'all', 'custom'];
// Tables behind the finance stat cards — a change in any silently refreshes the overview.
const FIN_RT_TABLES = ['financial_ledger', 'orders', 'payments', 'platform_expenses', 'subject_students'] as const;
const CATS = ['hosting', 'domain', 'sms_otp', 'apis', 'marketing', 'salaries', 'other'];

/**
 * The finance cards now use the shared stat card, so a number looks the same here as it
 * does on the dashboard and the visits tab: one figure, one accent, one trend line drawn
 * from the same rows the figure comes from. `color` is still accepted and ignored — a
 * colour per number was decoration, not information.
 */
function StatCard({ icon, title, value, avg, subtitle, sparkline }: { icon: React.ReactNode; title: string; value: string; avg?: string; subtitle?: string; color?: string; sparkline?: React.ReactNode }) {
  const note = [avg, subtitle].filter(Boolean).join(' · ');
  return (
    <StatCardShared
      icon={icon}
      label={title}
      value={<span dir="ltr">{value}</span>}
      footnote={note || undefined}
      sparkline={sparkline}
    />
  );
}

function Section({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-bold text-foreground break-words">{title}</h2>
        <p className="text-sm text-muted-foreground break-words">{subtitle}</p>
      </div>
      {children}
    </section>
  );
}

function MiniCard({ title, value, subtitle }: { title: string; value: string; subtitle?: string }) {
  return (
    <Card className="min-w-0">
      <CardContent className="p-4 space-y-1">
        <div className="text-sm font-medium text-muted-foreground break-words">{title}</div>
        <div className="text-xl font-bold text-foreground break-words tabular-nums">{value}</div>
        {subtitle && <p className="text-xs text-muted-foreground leading-relaxed break-words">{subtitle}</p>}
      </CardContent>
    </Card>

  );
}

const emptyForm = { title: '', category: 'hosting', amount: '', expense_date: new Date().toISOString().slice(0, 10), recurrence: 'none', recurrence_end: '', note: '' };

export default function AdminFinanceDashboard({ profile }: { profile: UserProfile }) {
  const { confirmDialog, confirm: askConfirm } = useConfirmDialog();
  const { t, direction, locale } = useTranslations();
  const isRTL = direction === 'rtl';
  const [tab, setTab] = useState<SubTab>('overview');
  const [refundSubTab, setRefundSubTab] = useState<'list' | 'requests'>('list');
  const [marginOpen, setMarginOpen] = useState(false);
  // Gateway fees, broken down by gateway and by period (this month / last month / this year).
  const [gatewayOpen, setGatewayOpen] = useState(false);
  // A month list and a year list, not fixed periods: the user picks the month and
  // the year, or the whole year. The key doubles as the cache key.
  const today0 = new Date();
  const [gatewayYear, setGatewayYear] = useState<number>(today0.getFullYear());
  const [gatewayMonth, setGatewayMonth] = useState<number | null>(today0.getMonth() + 1);
  const gatewayKey = `${gatewayYear}-${gatewayMonth ?? 'all'}`;
  const [gatewayByPeriod, setGatewayByPeriod] = useState<Record<string, { byGateway: Array<{ name: string; count: number; refunded: number; gross: number; fees: number }>; total: number } | null>>({});
  const [period, setPeriod] = useState<Period>('month');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [exporting, setExporting] = useState(false);
  const [compare, setCompare] = useState<'prev' | Group>('prev');
  const [data, setData] = useState<Overview | null>(null);

  // One trend line per money card, accumulated from the same per-bucket figures the card
  // is built from (`trend`), so the last point equals the number printed above it. The
  // counting cards (students, subscriptions, courses) have no per-bucket series in this
  // payload yet, so they draw the quiet baseline rather than a line that would disagree.
  const cardSeries = useMemo(() => {
    const trend = data?.trend ?? [];
    const acc = (pick: (p: (typeof trend)[number]) => number | undefined) => {
      let run = 0;
      return trend.map((p) => (run += pick(p) ?? 0));
    };
    const counts = data?.countTrend ?? [];
    const accCount = (pick: (p: (typeof counts)[number]) => number) => {
      let run = 0;
      return counts.map((p) => (run += pick(p) ?? 0));
    };
    return {
      gross: acc((p) => p.gross),
      teachers: acc((p) => p.teachers),
      platform: acc((p) => p.platformGross ?? p.platform),
      fees: acc((p) => p.fees),
      subscriptions: accCount((p) => p.subscriptions),
      // Both already cumulative in the payload: distinct courses / students so far in the period.
      courses: counts.map((p) => p.coursesSold),
    };
  }, [data?.trend, data?.countTrend]);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editId, setEditId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [formMsg, setFormMsg] = useState('');
  const [stmtOpen, setStmtOpen] = useState(false);

  const loc = 'en-US';
  const money = useCallback((n: number) => `${(Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${t('financeDash.currency')}`, [loc, t]);
  const mn = useCallback((n: number) => (Number(n) || 0).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 }), [loc]);
  const num = useCallback((n: number) => (Number(n) || 0).toLocaleString(loc, { maximumFractionDigits: 2 }), [loc]);
  const pct = (n: number | null) => (n === null ? t('financeDash.na') : `${n.toLocaleString(loc)}%`);

  const load = useCallback(async (silent = false) => {
    if (!silent) { setLoading(true); setError(false); }
    try {
      const headers = await getCachedAuthHeaders();
      const q = new URLSearchParams({ period });
      if (period === 'custom') { if (from) q.set('from', from); if (to) q.set('to', to); }
      if (compare !== 'prev') q.set('compare', compare);
      const [o, e] = await Promise.all([
        fetch(`/api/admin/finance/overview?${q}`, { headers }).then((r) => r.json()),
        fetch('/api/admin/finance/expenses', { headers }).then((r) => r.json()),
      ]);
      if (!o.success) throw new Error('overview');
      setData(o as Overview);
      setExpenses(e.success ? (e.data as Expense[]) : []);
    } catch { setError(true); } finally { if (!silent) setLoading(false); }
  }, [period, from, to, compare]);

  useEffect(() => { if (tab !== 'transactions') void load(); }, [load, tab]);

  // Each period is fetched from the same server-side statement the cards use, so the dialog and the card agree.
  useEffect(() => {
    if (!gatewayOpen || gatewayByPeriod[gatewayKey] !== undefined) return;
    let cancelled = false;
    (async () => {
      try {
        const headers = await getCachedAuthHeaders();
        const from = gatewayMonth === null
          ? `${gatewayYear}-01-01`
          : `${gatewayYear}-${String(gatewayMonth).padStart(2, '0')}-01`;
        const lastDay = gatewayMonth === null ? 31 : new Date(gatewayYear, gatewayMonth, 0).getDate();
        const to = gatewayMonth === null
          ? `${gatewayYear}-12-31`
          : `${gatewayYear}-${String(gatewayMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
        const r = await fetch(`/api/admin/finance/overview?period=custom&from=${from}&to=${to}`, { headers }).then((x) => x.json());
        if (cancelled) return;
        const rows = r?.success ? (r.extras?.byGateway ?? []) : null;
        setGatewayByPeriod((prev) => ({
          ...prev,
          [gatewayKey]: rows ? { byGateway: rows, total: r?.cards?.gatewayFees ?? 0 } : null,
        }));
      } catch {
        if (!cancelled) setGatewayByPeriod((prev) => ({ ...prev, [gatewayKey]: null }));
      }
    })();
    return () => { cancelled = true; };
  }, [gatewayOpen, gatewayKey, gatewayByPeriod, gatewayMonth, gatewayYear]);

  // Live stat cards: refetch silently when the money tables change.
  const rtRefetch = useCallback(() => { if (tab !== 'transactions') void load(true); }, [load, tab]);
  useRealtimeRefresh(FIN_RT_TABLES, rtRefetch);

  const saveExpense = async () => {
    const amount = Number(form.amount);
    if (!form.title.trim() || !(amount >= 0) || form.amount === '' || !form.expense_date) { setFormMsg(t('financeDash.e_invalid')); return; }
    const headers = { ...(await getCachedAuthHeaders()), 'Content-Type': 'application/json' };
    const body = JSON.stringify({
      title: form.title.trim(), category: form.category, amount, expense_date: form.expense_date, recurrence: form.recurrence,
      recurrence_end: form.recurrence !== 'none' && form.recurrence_end ? form.recurrence_end : null, note: form.note.trim() || null,
    });
    const res = await fetch(editId ? `/api/admin/finance/expenses/${editId}` : '/api/admin/finance/expenses', { method: editId ? 'PATCH' : 'POST', headers, body });
    const j = await res.json().catch(() => ({ success: false }));
    if (!j.success) { setFormMsg(j.error || t('financeDash.e_invalid')); return; }
    setForm(emptyForm); setEditId(null); setShowForm(false); setFormMsg('');
    await load();
  };
  const exportXlsx = async () => {
    setExporting(true);
    try {
      const headers = await getCachedAuthHeaders();
      const q = new URLSearchParams({ period });
      if (period === 'custom') { q.set('from', from); q.set('to', to); }
      const res = await fetch(`/api/admin/finance/export?${q}`, { headers });
      if (!res.ok) throw new Error('export failed');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `attendo-finance-${data?.period.from ?? ''}_${data?.period.to ?? ''}.xlsx`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } catch { setFormMsg(t('financeDash.exportFail')); }
    setExporting(false);
  };
  const removeExpense = async (id: string) => {
    if (!(await askConfirm({ title: t('financeDash.e_confirmDelete'), variant: 'destructive' }))) return;
    const headers = await getCachedAuthHeaders();
    await fetch(`/api/admin/finance/expenses/${id}`, { method: 'DELETE', headers });
    await load();
  };
  const startEdit = (e: Expense) => {
    setEditId(e.id); setShowForm(true); setFormMsg('');
    setForm({ title: e.title, category: e.category, amount: String(e.amount), expense_date: e.expense_date, recurrence: e.recurrence, recurrence_end: e.recurrence_end ?? '', note: e.note ?? '' });
  };

  const trendData = useMemo(() => (data?.trend ?? []).map((r) => ({ ...r })), [data]);
  const trendGroup = data?.period.group;
  const isHourly = trendGroup === 'hour';
  // Compact axis label: HH:00 for hourly buckets, DD/MM for days, MM/YYYY for months, YYYY for years.
  const trendTick = useCallback((k: string): string => {
    if (k.includes(' ')) return `${k.split(' ')[1]}:00`;
    if (k.length === 10) { const [y, m, d] = k.split('-'); return `${d}/${m}`; }
    if (k.length === 7) { const [y, m] = k.split('-'); return `${m}/${y}`; }
    return k;
  }, []);
  // Full bucket label for the tooltip header (keeps the date for hourly buckets).
  const trendFullLabel = useCallback((k: string): string => {
    if (k.includes(' ')) { const [d, h] = k.split(' '); const [y, m, dd] = d.split('-'); return `${dd}/${m}/${y} ${h}:00`; }
    if (k.length === 10) { const [y, m, d] = k.split('-'); return `${d}/${m}/${y}`; }
    return k;
  }, []);
  // One point per money movement (purchase / refund / expense), x = actual event time.
  const marginTrend = useMemo(() => {
    const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    const fmtFull = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
    return (data?.marginEvents ?? []).map((e) => {
      const d = new Date(e.t);
      return { key: fmt.format(d), full: fmtFull.format(d), profit: e.profit, margin: e.margin };
    });
  }, [data?.marginEvents]);
  // Margin chart: zoom (wheel / pinch / buttons), pan (drag), reset, axis mode.
  const [mZoom, setMZoom] = useState<[number, number] | null>(null);
  const [mZero, setMZero] = useState(false);
  const mWrapRef = useRef<HTMLDivElement | null>(null);
  const mPtrs = useRef(new Map<number, number>());
  const mGesture = useRef<null
    | { mode: 'pan'; startX: number; s0: number; e0: number }
    | { mode: 'pinch'; d0: number; s0: number; e0: number; frac: number }>(null);
  const mView = useMemo(() => (mZoom ? marginTrend.slice(mZoom[0], mZoom[1] + 1) : marginTrend), [marginTrend, mZoom]);
  const mRange = useMemo(() => {
    const vals = mView.map((d) => d.margin).filter((v): v is number => v != null);
    return vals.length ? { min: Math.min(...vals), max: Math.max(...vals) } : null;
  }, [mView]);
  // Money runs alongside the percentage: shown on its own axis, in the tooltip, and as a closing line.
  const mLast = mView.length ? mView[mView.length - 1] : null;
  const mZoomBy = useCallback((factor: number, frac = 0.5) => {
    const n = marginTrend.length; if (n < 3) return;
    const [s0, e0] = mZoom ?? [0, n - 1];
    const len = e0 - s0 + 1;
    const nl = Math.max(3, Math.min(n, Math.round(len * factor)));
    if (nl === len) return;
    const c = s0 + (len - 1) * frac;
    const ns = Math.max(0, Math.min(n - nl, Math.round(c - (nl - 1) * frac)));
    setMZoom(ns === 0 && nl === n ? null : [ns, ns + nl - 1]);
  }, [marginTrend.length, mZoom]);
  // Native non-passive wheel listener (React attaches wheel as passive).
  useEffect(() => {
    if (!marginOpen) return;
    const el = mWrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const frac = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      mZoomBy(e.deltaY < 0 ? 0.8 : 1.25, Math.max(0, Math.min(1, frac)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [marginOpen, mZoomBy]);
  const mOnPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    mPtrs.current.set(e.pointerId, e.clientX);
    const [s0, e0] = mZoom ?? [0, marginTrend.length - 1];
    if (mPtrs.current.size === 1) {
      mGesture.current = { mode: 'pan', startX: e.clientX, s0, e0 };
    } else if (mPtrs.current.size === 2) {
      const xs = [...mPtrs.current.values()];
      const rect = e.currentTarget.getBoundingClientRect();
      const mid = (xs[0] + xs[1]) / 2;
      mGesture.current = { mode: 'pinch', d0: Math.abs(xs[0] - xs[1]) || 1, s0, e0, frac: rect.width > 0 ? Math.max(0, Math.min(1, (mid - rect.left) / rect.width)) : 0.5 };
    }
  };
  const mOnPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!mPtrs.current.has(e.pointerId)) return;
    mPtrs.current.set(e.pointerId, e.clientX);
    const g = mGesture.current; if (!g) return;
    const n = marginTrend.length;
    if (g.mode === 'pan' && mPtrs.current.size === 1) {
      const rect = e.currentTarget.getBoundingClientRect();
      const len = g.e0 - g.s0 + 1;
      const dIdx = Math.round(((e.clientX - g.startX) * (len - 1)) / (rect.width || 1));
      if (dIdx !== 0) {
        const nl = Math.min(n, len);
        const ns = Math.max(0, Math.min(n - nl, g.s0 - dIdx));
        setMZoom(ns === 0 && nl === n ? null : [ns, ns + nl - 1]);
      }
    } else if (g.mode === 'pinch' && mPtrs.current.size === 2) {
      const xs = [...mPtrs.current.values()];
      const d = Math.abs(xs[0] - xs[1]) || 1;
      const len0 = g.e0 - g.s0 + 1;
      const nl = Math.max(3, Math.min(n, Math.round(len0 * (g.d0 / d))));
      const c = g.s0 + (len0 - 1) * g.frac;
      const ns = Math.max(0, Math.min(n - nl, Math.round(c - (nl - 1) * g.frac)));
      setMZoom(ns === 0 && nl === n ? null : [ns, ns + nl - 1]);
    }
  };
  const mOnPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    mPtrs.current.delete(e.pointerId);
    if (mPtrs.current.size === 0) { mGesture.current = null; return; }
    if (mPtrs.current.size === 1) {
      const [x] = [...mPtrs.current.values()];
      const [s0, e0] = mZoom ?? [0, marginTrend.length - 1];
      mGesture.current = { mode: 'pan', startX: x, s0, e0 };
    }
  };
  // Trend chart: 5 smooth series with the same zoom/pan machinery as the margin chart,
  // plus per-series show/hide legend chips.
  const trendRows = useMemo(() => trendData.map((r) => ({ ...r, netBefore: r.netProfit + r.expenses })), [trendData]);
  const TREND_SERIES: Array<{ key: 'netBefore' | 'netProfit' | 'expenses' | 'platformGross' | 'teachers' | 'refunds'; labelKey: string; color: string }> = [
    { key: 'netBefore', labelKey: 'financeDash.t_netBefore', color: '#0ea5e9' },
    { key: 'netProfit', labelKey: 'financeDash.t_netAfter', color: '#0d9488' },
    { key: 'expenses', labelKey: 'financeDash.t_expenses', color: '#f59e0b' },
    { key: 'platformGross', labelKey: 'financeDash.t_platformIncome', color: '#6366f1' },
    { key: 'teachers', labelKey: 'financeDash.t_teachers', color: '#475569' },
    { key: 'refunds', labelKey: 'financeDash.t_refunds', color: '#ef4444' },
  ];
  // The refunds series is the volume spike that flattens every profit line, so it
  // starts hidden; the legend chip turns it back on and the axis then widens with it.
  const [tHidden, setTHidden] = useState<Record<string, boolean>>({ refunds: true });
  const [tZoom, setTZoom] = useState<[number, number] | null>(null);
  const tWrapRef = useRef<HTMLDivElement | null>(null);
  const tPtrs = useRef(new Map<number, number>());
  const tGesture = useRef<null
    | { mode: 'pan'; startX: number; s0: number; e0: number }
    | { mode: 'pinch'; d0: number; s0: number; e0: number; frac: number }>(null);
  const tView = useMemo(() => (tZoom ? trendRows.slice(tZoom[0], tZoom[1] + 1) : trendRows), [trendRows, tZoom]);
  // Y range from the series actually drawn, so hiding refunds lets the profit lines fill the chart.
  const tDomain = useMemo<[number, number]>(() => {
    const shown = TREND_SERIES.filter((s) => !tHidden[s.key]);
    const vals: number[] = [];
    for (const row of tView) for (const s of shown) { const v = Number((row as unknown as Record<string, number>)[s.key]); if (Number.isFinite(v)) vals.push(v); }
    if (vals.length === 0) return [0, 1];
    const min = Math.min(0, ...vals);
    const max = Math.max(0, ...vals);
    if (min === max) return [min, min + 1];
    const pad = (max - min) * 0.08;
    return [min - (min < 0 ? pad : 0), max + pad];
  }, [tView, tHidden]);
  const tZoomBy = useCallback((factor: number, frac = 0.5) => {
    const n = trendRows.length; if (n < 3) return;
    const [s0, e0] = tZoom ?? [0, n - 1];
    const len = e0 - s0 + 1;
    const nl = Math.max(3, Math.min(n, Math.round(len * factor)));
    if (nl === len) return;
    const c = s0 + (len - 1) * frac;
    const ns = Math.max(0, Math.min(n - nl, Math.round(c - (nl - 1) * frac)));
    setTZoom(ns === 0 && nl === n ? null : [ns, ns + nl - 1]);
  }, [trendRows.length, tZoom]);
  // Native non-passive wheel listener (React attaches wheel as passive).
  useEffect(() => {
    const el = tWrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const frac = rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0.5;
      tZoomBy(e.deltaY < 0 ? 0.8 : 1.25, Math.max(0, Math.min(1, frac)));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [tZoomBy]);
  const tOnPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    tPtrs.current.set(e.pointerId, e.clientX);
    const [s0, e0] = tZoom ?? [0, trendRows.length - 1];
    if (tPtrs.current.size === 1) {
      tGesture.current = { mode: 'pan', startX: e.clientX, s0, e0 };
    } else if (tPtrs.current.size === 2) {
      const xs = [...tPtrs.current.values()];
      const rect = e.currentTarget.getBoundingClientRect();
      const mid = (xs[0] + xs[1]) / 2;
      tGesture.current = { mode: 'pinch', d0: Math.abs(xs[0] - xs[1]) || 1, s0, e0, frac: rect.width > 0 ? Math.max(0, Math.min(1, (mid - rect.left) / rect.width)) : 0.5 };
    }
  };
  const tOnPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!tPtrs.current.has(e.pointerId)) return;
    tPtrs.current.set(e.pointerId, e.clientX);
    const g = tGesture.current; if (!g) return;
    const n = trendRows.length;
    if (g.mode === 'pan' && tPtrs.current.size === 1) {
      const rect = e.currentTarget.getBoundingClientRect();
      const len = g.e0 - g.s0 + 1;
      const dIdx = Math.round(((e.clientX - g.startX) * (len - 1)) / (rect.width || 1));
      if (dIdx !== 0) {
        const nl = Math.min(n, len);
        const ns = Math.max(0, Math.min(n - nl, g.s0 - dIdx));
        setTZoom(ns === 0 && nl === n ? null : [ns, ns + nl - 1]);
      }
    } else if (g.mode === 'pinch' && tPtrs.current.size === 2) {
      const xs = [...tPtrs.current.values()];
      const d = Math.abs(xs[0] - xs[1]) || 1;
      const len0 = g.e0 - g.s0 + 1;
      const nl = Math.max(3, Math.min(n, Math.round(len0 * (g.d0 / d))));
      const c = g.s0 + (len0 - 1) * g.frac;
      const ns = Math.max(0, Math.min(n - nl, Math.round(c - (nl - 1) * g.frac)));
      setTZoom(ns === 0 && nl === n ? null : [ns, ns + nl - 1]);
    }
  };
  const tOnPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    tPtrs.current.delete(e.pointerId);
    if (tPtrs.current.size === 0) { tGesture.current = null; return; }
    if (tPtrs.current.size === 1) {
      const [x] = [...tPtrs.current.values()];
      const [s0, e0] = tZoom ?? [0, trendRows.length - 1];
      tGesture.current = { mode: 'pan', startX: x, s0, e0 };
    }
  };
  // Reset the zoom when the period (and thus the buckets) changes.
  const trendPeriodKey = `${data?.period.from ?? ''}|${data?.period.to ?? ''}`;
  useEffect(() => { setTZoom(null); }, [trendPeriodKey]);
  const subTabs: Array<{ id: SubTab; label: string }> = [
    { id: 'overview', label: t('financeDash.tabOverview') }, { id: 'transactions', label: t('financeDash.tabTransactions') }, { id: 'expenses', label: t('financeDash.tabExpenses') }, { id: 'refunds', label: t('financeDash.tabRefunds') },
  ];
  const sel = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

  const periodBar = (
    <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
      <div className="space-y-1 min-w-[10rem] flex-1 sm:flex-none">
        <Label className="text-xs">{t('financeDash.period')}</Label>
        <select className={`${sel} w-full`} value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          {PERIODS.map((p) => <option key={p} value={p}>{t(`financeDash.p_${p}`)}</option>)}
        </select>
      </div>
      {period === 'custom' && (
        <>
          <div className="space-y-1"><Label className="text-xs">{t('financeDash.from')}</Label><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-9 w-40" /></div>
          <div className="space-y-1"><Label className="text-xs">{t('financeDash.to')}</Label><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 w-40" /></div>
        </>
      )}
      {data && <span className="text-xs text-muted-foreground pb-2 inline-flex gap-1" dir="ltr"><bdi>{data.period.from}</bdi><span>→</span><bdi>{data.period.to}</bdi></span>}
    </div>
  );

  // The Excel export stays pinned at the top corner of the header on every
  // tab of the financial dashboard (add-expense lives inside the expenses tab).
  const header = (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold text-foreground flex items-center gap-2 break-words"><Landmark className="h-6 w-6 text-sky-600 dark:text-foreground shrink-0" />{t('financeDash.title')}</h1>
        <p className="text-sm text-muted-foreground mt-1 break-words">{t('financeDash.subtitle')}</p>
      </div>
      <Button variant="outline" className="shrink-0" disabled={exporting} onClick={() => void exportXlsx()}>
        <Download className="h-4 w-4 me-1" />{exporting ? t('financeDash.exporting') : t('financeDash.exportBtn')}
      </Button>
    </div>
  );

  const tabIcons: Record<SubTab, React.ReactNode> = { overview: <Landmark className="h-4 w-4" />, expenses: <Wallet className="h-4 w-4" />, transactions: <Receipt className="h-4 w-4" />, refunds: <RotateCcw className="h-4 w-4" /> };
  const tabsBar = (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 rounded-xl bg-muted p-1" role="tablist">
      {subTabs.map((s) => (
        <button key={s.id} role="tab" aria-selected={tab === s.id} onClick={() => setTab(s.id)}
          className={`flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2 rounded-lg px-2 py-2.5 text-xs sm:text-sm font-semibold text-center break-words transition-colors ${tab === s.id ? 'bg-sky-700 text-white shadow dark:bg-sky-700 dark:text-white' : 'text-muted-foreground hover:bg-background'}`}>
          {tabIcons[s.id]}<span className="min-w-0">{s.label}</span>
        </button>
      ))}
    </div>
  );

  if (tab === 'transactions') {
    return (<div className="space-y-6" dir={direction}>{header}{tabsBar}<AdminFinancialSection profile={profile} transactionsOnly /></div>);
  }
  if (tab === 'refunds') {
    const refundSubs: Array<{ id: 'list' | 'requests'; label: string }> = [
      { id: 'list', label: t('financeDash.tabRefundsList') },
      { id: 'requests', label: t('financeDash.tabRefundRequests') },
    ];
    return (
      <div className="space-y-6" dir={direction}>
        {header}{tabsBar}
        <div className="space-y-4">
          <RefundWindowCard mode="request" />
          <div className="flex gap-1 rounded-xl bg-muted p-1 w-fit" role="tablist">
            {refundSubs.map((s) => (
              <button key={s.id} role="tab" aria-selected={refundSubTab === s.id} onClick={() => setRefundSubTab(s.id)}
                className={`rounded-lg px-3 py-2 text-xs sm:text-sm font-semibold transition-colors ${refundSubTab === s.id ? 'bg-sky-700 text-white shadow dark:bg-sky-700 dark:text-white' : 'text-muted-foreground hover:bg-background'}`}>
                {s.label}
              </button>
            ))}
          </div>
          {refundSubTab === 'list' ? <RefundsList role="admin" /> : <RefundRequestsCard />}
        </div>
      </div>
    );
  }

  const body = () => {
    if (loading && !data) return <div className="text-sm text-muted-foreground py-10 text-center">{t('financeDash.loading')}</div>;
    if (error || !data) return (<div className="py-10 text-center space-y-3"><p className="text-sm text-destructive">{t('financeDash.error')}</p><Button variant="outline" onClick={() => void load()}>{t('financeDash.retry')}</Button></div>);
    const d = data; const s = d.statement; const c = d.cards; const x = d.extras;
    // A coin fee the gateway has not reported yet is not zero: it is unknown. The rows below say so
    // and the coin net carries an "≈" so nobody reads a ceiling as a settled figure.
    const coinsUnread = s.coinFeesUnread > 0;
    const approx = (value: number) => (coinsUnread ? `≈ ${money(value)}` : money(value));
    const stmtRows: Array<{ label: string; value: number; strong?: boolean; negative?: boolean; hint?: string }> = [
      { label: t('financeDash.s_gross'), value: s.grossCollected, strong: true },
      { label: t('financeDash.s_fees'), value: s.gatewayFees, negative: true },
      { label: t('financeDash.s_refunds'), value: s.refunds, negative: true },
      { label: t('financeDash.s_net'), value: s.netReceived, strong: true },
      { label: t('financeDash.s_teachers'), value: s.teachersShare, negative: true },
      { label: t('financeDash.s_platformGross'), value: s.platformGrossIncome, strong: true },
      { label: t('financeDash.s_refundFees'), value: s.refundFees, negative: true },
      { label: t('financeDash.s_expenses'), value: s.expenses, negative: true },
      { label: t('financeDash.s_profit'), value: s.netProfit, strong: true },
      // The coins rail: its own money, its own gateway fee, added to the profit at the end.
      { label: t('financeDash.s_coinGross'), value: s.coinRevenue },
      {
        label: t('financeDash.s_coinFees'),
        value: s.coinFees,
        negative: true,
        hint: coinsUnread
          ? `${num(s.coinFeesUnread)} ${t('financeDash.s_coinFeesUnread')}`
          : undefined,
      },
      { label: t('financeDash.s_coinNet'), value: s.coinNet, strong: true },
      { label: t('financeDash.s_totalProfit'), value: s.totalNetProfit, strong: true },
    ];
    const cmp: Array<[keyof Overview['comparison'], string, boolean]> = [
      ['revenue', t('financeDash.cmp_revenue'), true], ['platformShare', t('financeDash.cmp_platform'), true], ['netProfit', t('financeDash.cmp_profit'), true], ['subscriptions', t('financeDash.cmp_subs'), false],
    ];
    // Where the collected revenue that stayed goes: teacher share, gateway fees, platform share.
    // A refund is not a slice of revenue (it reverses revenue), so it gets its own line below.
    const alloc = [
      { key: 'teachers', label: t('financeDash.a_teachers'), value: Math.max(0, s.teachersShare), color: '#6366f1' },
      { key: 'fees', label: t('financeDash.a_fees'), value: Math.max(0, s.gatewayFees), color: '#f59e0b' },
      { key: 'platform', label: t('financeDash.a_platform'), value: Math.max(0, s.platformGrossIncome), color: '#14b8a6' },
    ];
    const allocTotal = alloc.reduce((sum, a) => sum + a.value, 0);
    const modeLabel = (m: string) => t(`financeDash.mode_${m}`);
    const cur = loading ? 'opacity-60' : '';

    if (tab === 'expenses') {
      return (
        <div className={`space-y-6 ${cur}`}>
          <Section title={t('financeDash.e_list')} subtitle={t('financeDash.e_listSub')}>
            {!showForm && (
              <Button className="w-full sm:w-auto bg-sky-700 text-white hover:bg-sky-800 dark:bg-sky-700 dark:text-white" onClick={() => { setShowForm(true); setEditId(null); setForm(emptyForm); setFormMsg(''); }}>
                <Plus className="h-4 w-4 me-1" />{t('financeDash.e_add')}
              </Button>
            )}
            {showForm && (
              <Card><CardHeader><CardTitle className="text-base">{editId ? t('financeDash.e_edit') : t('financeDash.e_add')}</CardTitle></CardHeader>
                <CardContent className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
                    <div className="space-y-1"><Label>{t('financeDash.e_title')}</Label><Input maxLength={120} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></div>
                    <div className="space-y-1"><Label>{t('financeDash.e_category')}</Label>
                      <select className={`${sel} w-full`} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{CATS.map((k) => <option key={k} value={k}>{t(`financeDash.cat_${k}`)}</option>)}</select></div>
                    <div className="space-y-1"><Label>{t('financeDash.e_amount')}</Label><Input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
                    <div className="space-y-1"><Label>{t('financeDash.e_date')}</Label><Input type="date" value={form.expense_date} onChange={(e) => setForm({ ...form, expense_date: e.target.value })} /></div>
                    <div className="space-y-1"><Label>{t('financeDash.e_recurrence')}</Label>
                      <select className={`${sel} w-full`} value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>{['none', 'monthly', 'yearly'].map((k) => <option key={k} value={k}>{t(`financeDash.r_${k}`)}</option>)}</select></div>
                    {form.recurrence !== 'none' && <div className="space-y-1"><Label>{t('financeDash.e_recEnd')}</Label><Input type="date" value={form.recurrence_end} onChange={(e) => setForm({ ...form, recurrence_end: e.target.value })} /></div>}
                  </div>
                  <div className="space-y-1"><Label>{t('financeDash.e_note')}</Label><Textarea maxLength={500} rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
                  {formMsg && <p className="text-sm text-destructive break-words">{formMsg}</p>}
                  <div className="flex gap-2"><Button size="sm" onClick={() => void saveExpense()}>{t('financeDash.e_save')}</Button><Button size="sm" variant="outline" onClick={() => { setEditId(null); setForm(emptyForm); setFormMsg(''); setShowForm(false); }}>{t('financeDash.e_cancel')}</Button></div>
                </CardContent></Card>
            )}
            {expenses.length === 0 ? <p className="text-sm text-muted-foreground">{t('financeDash.e_none')}</p> : (
              <div className="space-y-2">
                {expenses.map((e) => (
                  <Card key={e.id}><CardContent className="p-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 basis-56 space-y-1">
                      <div className="font-semibold break-words">{e.title}</div>
                      <div className="text-xs text-muted-foreground break-words">{t(`financeDash.cat_${e.category}`)} · <span dir="ltr">{e.expense_date}</span> · {t(`financeDash.r_${e.recurrence}`)}{e.recurrence_end ? ` → ${e.recurrence_end}` : ''}</div>
                      {e.note && <div className="text-xs text-muted-foreground break-words">{e.note}</div>}
                    </div>
                    <div className="font-bold break-words">{money(Number(e.amount))}</div>
                    <div className="flex gap-1">
                      <Button size="icon" variant="ghost" aria-label={t('financeDash.e_edit_btn')} onClick={() => startEdit(e)}><Pencil className="h-4 w-4" /></Button>
                      <Button size="icon" variant="ghost" aria-label={t('financeDash.e_delete')} onClick={() => void removeExpense(e.id)}><Trash2 className="h-4 w-4 text-destructive" /></Button>
                    </div>
                  </CardContent></Card>
                ))}
              </div>
            )}
          </Section>
          <Section title={t('financeDash.secExpensesSummary')} subtitle={t('financeDash.e_feeNote')}>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              <MiniCard title={t('financeDash.e_total')} value={money(d.expenses.total)} subtitle={`${d.period.from}  /  ${d.period.to}`} />
              {d.expenses.byCategory.map((r) => (<MiniCard key={r.category} title={t(`financeDash.cat_${r.category}`)} value={money(r.amount)} subtitle={t('financeDash.e_byCategory')} />))}
            </div>
          </Section>
        </div>
      );
    }

    return (
      <div className={`flex flex-col xl:grid xl:grid-cols-[minmax(0,1fr)_22rem] xl:items-start gap-6 ${cur}`}>
        <aside className="order-first xl:order-last xl:sticky xl:top-4 space-y-3 min-w-0">
          <button type="button" onClick={() => setStmtOpen(!stmtOpen)} aria-expanded={stmtOpen}
            className="xl:hidden flex w-full items-center justify-between gap-2 rounded-xl border bg-card px-4 py-3 text-start font-semibold shadow-sm">
            <span className="flex items-center gap-2 min-w-0"><Receipt className="h-4 w-4 shrink-0 text-sky-600 dark:text-foreground" /><span className="break-words">{t('financeDash.secStatement')}</span></span>
            <span className="text-xs text-muted-foreground shrink-0">{stmtOpen ? t('financeDash.hide') : t('financeDash.show')}</span>
          </button>
          <div className={`${stmtOpen ? 'block' : 'hidden'} xl:block space-y-3`}>
            <div className="hidden xl:block"><h2 className="text-lg font-bold">{t('financeDash.secStatement')}</h2><p className="text-xs text-muted-foreground break-words">{t('financeDash.secStatementSub')}</p></div>
          <Card><CardContent className="p-3 space-y-4">
            <div className="divide-y rounded-xl border overflow-hidden">
              {stmtRows.map((r) => (
                <div key={r.label} className={`flex items-center justify-between gap-3 px-3 py-2.5 ${r.strong ? 'bg-sky-50 dark:bg-sky-950/40 font-bold' : ''}`}>
                  <span className="min-w-0 flex-1 break-words text-sm">
                    {r.label}
                    {r.hint ? <span className="block text-[11px] font-normal text-amber-600 dark:text-amber-400">{r.hint}</span> : null}
                  </span>
                  <span className="text-end shrink-0 max-w-[60%]">
                    <span className={`block tabular-nums break-words ${r.negative ? 'text-rose-600 dark:text-rose-300' : ''}`} dir="ltr">
                      {r.negative && r.value > 0 ? '−' : ''}
                      {!r.negative && coinsUnread && (r.label === t('financeDash.s_coinNet') || r.label === t('financeDash.s_totalProfit'))
                        ? approx(r.value)
                        : money(r.value)}
                    </span>
                    <span className="block text-xs font-normal text-muted-foreground" dir="ltr">{s.grossCollected > 0 ? `${((r.value / s.grossCollected) * 100).toLocaleString(loc, { maximumFractionDigits: 1 })}%` : ''}</span>
                  </span>
                </div>
              ))}
            </div>
            {coinsUnread ? (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] leading-5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                {`${num(s.coinFeesUnread)} ${t('financeDash.s_coinFeesUnread')} — ${t('financeDash.s_coinFeesNote')}`}
              </p>
            ) : null}
            <div className="space-y-2">
              <div className="text-sm font-semibold">{t('financeDash.allocTitle')}</div>
              <p className="text-xs text-muted-foreground break-words">{t('financeDash.allocSub')}</p>
              {allocTotal > 0 && s.netReceived > 0 ? (<>
                <div className="h-40" dir="ltr"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={alloc.filter((a) => a.value > 0)} dataKey="value" nameKey="label" innerRadius={42} outerRadius={68} paddingAngle={2} stroke="none">{alloc.filter((a) => a.value > 0).map((a) => <Cell key={a.key} fill={a.color} />)}</Pie><Tooltip formatter={(v) => money(Number(v))} /></PieChart></ResponsiveContainer></div>
                <div className="grid grid-cols-1 gap-y-1.5 text-sm">
                  {alloc.map((a) => (
                    <div key={a.key} className="flex items-center gap-2 min-w-0">
                      <span className="h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: a.color }} />
                      <span className="min-w-0 flex-1 break-words">{a.label}</span>
                      <span className="tabular-nums shrink-0" dir="ltr">{`${((a.value / allocTotal) * 100).toLocaleString(loc, { maximumFractionDigits: 1 })}%`}</span>
                    </div>
                  ))}
                </div>
              </>) : (
                <p className="rounded-md bg-muted/50 px-3 py-4 text-center text-sm text-muted-foreground break-words">{t('financeDash.allocEmpty')}</p>
              )}
              <div className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 break-words">{t('financeDash.allocRefunds')}</span>
                <span className="shrink-0 tabular-nums font-semibold text-rose-600 dark:text-rose-300" dir="ltr">{s.refunds > 0 ? '−' : ''}{money(s.refunds)}</span>
              </div>
              <p className="text-[11px] text-muted-foreground break-words">{t('financeDash.allocRefundsNote')}</p>
            </div>
            <div className={`flex items-start gap-2 rounded-md p-2 text-xs break-words ${s.check.ok ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-500/15 dark:text-foreground' : 'bg-red-50 text-red-800 dark:bg-rose-500/15 dark:text-rose-300'}`}>
              {s.check.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
              <span className="min-w-0">{s.check.ok ? t('financeDash.checkOk') : `${t('financeDash.checkBad')} ${money(s.check.difference)}`}</span>
            </div>
            {s.noGatewayData.orders > 0 && <p className="text-xs text-amber-700 dark:text-foreground break-words">{t('financeDash.noGateway')} {num(s.noGatewayData.orders)} ({money(s.noGatewayData.gross)})</p>}
            {(d.warnings?.length ?? 0) > 0 && (
              <div role="status" className="rounded-md bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-800 dark:bg-amber-500/15 dark:text-amber-200">
                <span className="block font-bold">{t('financial.warnings.incompleteTitle')}</span>
                {(d.warnings ?? []).map((w) => (<span key={w} className="block break-words">{t(`financial.warnings.${w}`)}</span>))}
              </div>
            )}
          </CardContent></Card>
            <div className="grid grid-cols-1 gap-2">
              <MiniCard title={t('financeDash.owed')} value={money(x.payouts.owedToTeachers)} />
              <MiniCard title={t('financeDash.settled')} value={money(x.payouts.settledAllTime)} />
            </div>
          </div>
        </aside>
        <div className="space-y-8 min-w-0">
        <Section title={t('financeDash.secCards')} subtitle={t('financeDash.secCardsSub')}>
          <div className="rounded-xl bg-sky-700 text-white px-4 py-3 flex flex-wrap items-center justify-between gap-4 dark:bg-sky-700 dark:text-white">
            <div className="min-w-0 flex-1 basis-48"><div className="text-sm sm:text-base font-semibold">{t('financeDash.s_profit')}</div><div className="text-2xl sm:text-3xl font-bold tabular-nums break-words">{money(s.netProfit)}</div></div>
            <button type="button" onClick={() => setMarginOpen(true)} title={t('financeDash.m_marginTrend')} aria-label={`${t('financeDash.s_margin')}: ${pct(s.marginPct)}. ${t('financeDash.m_open')}`} className="flex flex-1 sm:flex-initial items-center justify-end gap-3 self-stretch rounded-lg px-3 py-2 text-start hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70 transition-colors cursor-pointer">
              <svg viewBox="0 0 72 72" className="h-14 w-14 shrink-0 -rotate-90" aria-hidden="true">
                <circle cx="36" cy="36" r="30" fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="8" />
                <circle cx="36" cy="36" r="30" fill="none" stroke="#fff" strokeWidth="8" strokeLinecap="round" strokeDasharray={`${(Math.max(0, Math.min(100, s.marginPct ?? 0)) / 100) * 188.5} 188.5`} />
              </svg>
              <div className="min-w-0"><div className="text-sm font-medium">{t('financeDash.s_margin')}</div><div className="text-xl font-bold tabular-nums" dir="ltr">{pct(s.marginPct)}</div><div className="text-[11px] font-normal text-white/70">{t('financeDash.m_open')}</div></div>
            </button>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <StatCard color="bg-sky-700 text-white" icon={<Banknote className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_courseRevenue')} value={money(c.courseRevenue)} avg={`${t('financeDash.avg')}: ${money(c.avg.perOrder)} ${t('financeDash.avgPerOrder')}`} subtitle={t('financeDash.c_courseRevenue_s')} />
            <StatCard sparkline={<Sparkline values={cardSeries.gross} />} color="bg-teal-700 text-white" icon={<Wallet className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_gross')} value={money(c.grossCollected)} avg={`${t('financeDash.avg')}: ${money(c.avg.perSubscription)} ${t('financeDash.avgPerSub')}`} subtitle={t('financeDash.c_gross_s')} />
            <StatCard sparkline={<Sparkline values={cardSeries.teachers} />} color="bg-sky-600 text-white" icon={<GraduationCap className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_teachers')} value={money(c.teachersShare)} avg={`${t('financeDash.avg')}: ${money(c.avg.teacherPerSubscription)} ${t('financeDash.avgPerSub')}`} subtitle={t('financeDash.c_teachers_s')} />
            <StatCard sparkline={<Sparkline values={cardSeries.platform} />} color="bg-teal-600 text-white" icon={<TrendingUp className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_platform')} value={money(c.platformShare)} avg={`${t('financeDash.avg')}: ${money(c.avg.platformPerSubscription)} ${t('financeDash.avgPerSub')}`} subtitle={t('financeDash.c_platform_s')} />
            <button
              type="button"
              onClick={() => setGatewayOpen(true)}
              className="min-w-0 rounded-xl text-start transition-shadow hover:ring-2 hover:ring-white/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              aria-label={`${t('financeDash.c_fees')} — ${t('financeDash.byGateway')}`}
            >
              <StatCard sparkline={<Sparkline values={cardSeries.fees} />} color="bg-sky-800 text-white" icon={<Coins className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_fees')} value={money(c.gatewayFees)} avg={`${t('financeDash.avg')}: ${money(c.avg.feePerSubscription)} ${t('financeDash.avgPerSub')}`} subtitle={t('financeDash.c_fees_s')} />
            </button>
            <StatCard color="bg-teal-800 text-white" icon={<Users className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_students')} value={num(c.registeredStudents)} subtitle={t('financeDash.c_students_s')} />
            <StatCard color="bg-sky-700 text-white" icon={<Receipt className="h-4 w-4" strokeWidth={2.2} />} sparkline={<Sparkline values={cardSeries.subscriptions} />} title={t('financeDash.c_subs')} value={num(c.subscriptions)} avg={`${t('financeDash.avg')}: ${num(c.avg.subscriptionsPerStudent)} ${t('financeDash.avgPerStudent')}`} subtitle={t('financeDash.c_subs_s')} />
            <StatCard color="bg-teal-700 text-white" icon={<GraduationCap className="h-4 w-4" strokeWidth={2.2} />} sparkline={<Sparkline values={cardSeries.courses} />} title={t('financeDash.c_courses')} value={num(c.coursesSold)} avg={`${t('financeDash.avg')}: ${money(c.avg.revenuePerCourse)} ${t('financeDash.avgPerCourse')}`} subtitle={t('financeDash.c_courses_s')} />
            <StatCard color="bg-sky-700 text-white" icon={<Users className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_unique')} value={num(c.uniqueStudents)} avg={`${t('financeDash.avg')}: ${money(c.avg.spendPerStudent)} ${t('financeDash.avgPerStudent')}`} subtitle={t('financeDash.c_unique_s')} />
            <StatCard color="bg-teal-600 text-white" icon={<Gift className="h-4 w-4" strokeWidth={2.2} />} title={t('financeDash.c_free')} value={num(c.freeSubscriptions)} subtitle={t('financeDash.c_free_s')} />
            <StatCard
              color="bg-sky-900 text-white"
              icon={<Coins className="h-4 w-4" strokeWidth={2.2} />}
              title={t('financeDash.c_coins')}
              value={d.coins.feesUnread ? `≈ ${money(d.coins.net)}` : money(d.coins.net)}
              avg={`${num(d.coins.count)} ${t('financeDash.c_coins_orders')} · ${t('financeDash.c_coins_gross')} ${money(d.coins.gross)}`}
              subtitle={
                d.coins.stranded > 0
                  ? `${t('financeDash.c_coins_s')} — ${num(d.coins.stranded)} ${t('financeDash.c_coins_stranded')}`
                  : d.coins.missingFees > 0
                    ? `${t('financeDash.c_coins_s')} — ${num(d.coins.missingFees)} ${t('financeDash.c_coins_noFee')}`
                    : t('financeDash.c_coins_s')
              }
            />
          </div>
        </Section>

        <Section title={t('financeDash.secTrend')} subtitle={t('financeDash.secTrendSub')}>
          <Card><CardContent className="p-3">
            {trendData.length === 0 ? <p className="text-sm text-muted-foreground py-6 text-center">{t('financeDash.noData')}</p> : (<>
              <p className="mb-2 text-xs text-muted-foreground">{t('financeDash.t_caption')}</p>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                {TREND_SERIES.map((sdef) => {
                  const off = !!tHidden[sdef.key];
                  return (
                    <button key={sdef.key} type="button" onClick={() => setTHidden((h) => ({ ...h, [sdef.key]: !h[sdef.key] }))}
                      aria-pressed={!off}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${off ? 'opacity-40' : ''}`}>
                      <span className="inline-block h-0.5 w-4 rounded" style={{ backgroundColor: sdef.color }} />
                      {t(sdef.labelKey)}
                    </button>
                  );
                })}
                <span className="ms-auto inline-flex gap-1">
                  <Button size="sm" variant="outline" onClick={() => tZoomBy(0.8)}>{t('financeDash.m_zoomIn')}</Button>
                  <Button size="sm" variant="outline" onClick={() => tZoomBy(1.25)}>{t('financeDash.m_zoomOut')}</Button>
                  <Button size="sm" variant="outline" onClick={() => setTZoom(null)} disabled={!tZoom}>{t('financeDash.m_reset')}</Button>
                </span>
              </div>
              <p className="mb-1 text-[10px] text-muted-foreground">{t('financeDash.m_hint')}</p>
              <div ref={tWrapRef} className="h-72 touch-none select-none" dir="ltr" onPointerDown={tOnPointerDown} onPointerMove={tOnPointerMove} onPointerUp={tOnPointerUp} onPointerCancel={tOnPointerUp}><ResponsiveContainer width="100%" height="100%"><ComposedChart data={tView} margin={{ top: 4, right: 12, bottom: 18, left: 8 }}><CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="key" fontSize={11} tickFormatter={trendTick} minTickGap={30} label={{ value: t(isHourly ? 'financeDash.axis_time' : 'financeDash.axis_date'), position: 'insideBottom', offset: -12, fontSize: 11 }} />
                <YAxis fontSize={11} width={68} domain={tDomain} tickFormatter={(v) => mn(Number(v))} label={{ value: t('financeDash.currency'), angle: -90, position: 'insideLeft', offset: 4, fontSize: 11 }} />
                <Tooltip formatter={(v) => money(Number(v))} labelFormatter={(k) => trendFullLabel(String(k))} />
                {TREND_SERIES.filter((sdef) => !tHidden[sdef.key]).map((sdef) => (
                  <Line key={sdef.key} type="monotone" dataKey={sdef.key} name={t(sdef.labelKey)} stroke={sdef.color} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                ))}</ComposedChart></ResponsiveContainer></div></>)}
          </CardContent></Card>
        </Section>

        <Section title={t('financeDash.secExtras')} subtitle={t('financeDash.secExtrasSub')}>
          <Card><CardContent className="p-0">
            <div className="grid grid-cols-1 sm:grid-cols-2 sm:divide-x sm:divide-x-reverse">
              {([
                [t('financeDash.x_refunds'), `${num(x.refunds.count)} · ${mn(x.refunds.amount)}`],
                [t('financeDash.x_pending'), num(x.pendingPayments)],
                [t('financeDash.x_failed'), num(x.failedPayments)],
                [t('financeDash.x_active'), num(x.activeSubscriptionsNow)],
                [t('financeDash.x_new'), num(x.newSubscriptions)],
                [t('financeDash.x_renewals'), num(x.renewals)],
              ] as Array<[string, string]>).map(([l, v]) => (
                <div key={l} className="flex items-center justify-between gap-3 border-b px-4 py-3 last:border-b-0">
                  <span className="min-w-0 break-words text-sm text-muted-foreground">{l}</span>
                  <span className="shrink-0 font-bold tabular-nums">{v}</span>
                </div>
              ))}
            </div>
          </CardContent></Card>
        </Section>

        <Section title={t('financeDash.secCompare')} subtitle={`${t('financeDash.secCompareSub')} (${t('financeDash.inEgp')})`}>
          <div className="space-y-1 max-w-xs">
            <Label className="text-xs">{t('financeDash.group')}</Label>
            <select className={`${sel} w-full`} value={compare} onChange={(e) => setCompare(e.target.value as 'prev' | Group)}>
              <option value="prev">{t('financeDash.g_auto')}</option>
              <option value="day">{t('financeDash.g_day')}</option><option value="month">{t('financeDash.g_month')}</option><option value="year">{t('financeDash.g_year')}</option>
            </select>
          </div>
          <Card><CardContent className="p-0">
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-4 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground">
              <span>{t('financeDash.colMetric')}</span><span className="text-end">{t('financeDash.current')}</span><span className="text-end">{t('financeDash.previous')}</span><span className="text-end">{t('financeDash.colChange')}</span>
            </div>
            {cmp.map(([k, label, isMoney]) => {
              const v = d.comparison[k]; const f = (n: number) => (isMoney ? mn(n) : num(n));
              const up = (v.changePct ?? 0) > 0; const down = (v.changePct ?? 0) < 0;
              return (
                <div key={k} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto] items-center gap-x-4 border-b px-4 py-3 text-sm last:border-b-0">
                  <span className="min-w-0 break-words font-medium">{label}</span>
                  <span className="text-end font-bold tabular-nums">{f(v.current)}</span>
                  <span className="text-end tabular-nums text-muted-foreground">{f(v.previous)}</span>
                  <span className={`text-end tabular-nums font-semibold ${up ? 'text-teal-700 dark:text-foreground' : down ? 'text-rose-600 dark:text-rose-300' : 'text-muted-foreground'}`} dir="ltr">{v.changePct === null ? t('financeDash.na') : `${up ? '+' : ''}${v.changePct.toLocaleString(loc)}%`}</span>
                </div>
              );
            })}
          </CardContent></Card>
        </Section>

        <Section title={t('financeDash.secBreakdown')} subtitle={`${t('financeDash.secBreakdownSub')} (${t('financeDash.inEgp')})`}>
          <div className="grid grid-cols-1 gap-4">
            <Card><CardContent className="p-0">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-4 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground"><span>{t('financeDash.byGateway')}</span><span className="text-end">{t('financeDash.colOrders')}</span><span className="text-end">{t('financeDash.colRefunded')}</span><span className="text-end">{t('financeDash.t_gross')}</span><span className="text-end">{t('financeDash.colFees')}</span></div>
              {x.byGateway.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t('financeDash.noData')}</p> : x.byGateway.map((g, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-4 border-b px-4 py-3 text-sm last:border-b-0"><span className="min-w-0 break-words font-medium">{g.name || t('financeDash.na')}</span><span className="text-end tabular-nums">{num(g.count)}</span><span className="text-end tabular-nums text-muted-foreground">{num(g.refunded)}</span><span className="text-end font-bold tabular-nums">{mn(g.gross)}</span><span className="text-end tabular-nums text-muted-foreground">{mn(g.fees)}</span></div>))}
            </CardContent></Card>
            <Card><CardContent className="p-0">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-4 border-b bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground"><span>{t('financeDash.byMode')}</span><span className="text-end">{t('financeDash.colOrders')}</span><span className="text-end">{t('financeDash.colRefunded')}</span><span className="text-end">{t('financeDash.t_gross')}</span><span className="text-end">{t('financeDash.colFees')}</span></div>
              {x.byFeeMode.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t('financeDash.noData')}</p> : x.byFeeMode.map((g) => (
                <div key={g.mode} className="grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-4 border-b px-4 py-3 text-sm last:border-b-0"><span className="min-w-0 break-words font-medium">{modeLabel(g.mode)}</span><span className="text-end tabular-nums">{num(g.count)}</span><span className="text-end tabular-nums text-muted-foreground">{num(g.refunded)}</span><span className="text-end font-bold tabular-nums">{mn(g.gross)}</span><span className="text-end tabular-nums text-muted-foreground">{mn(g.fees)}</span></div>))}
            </CardContent></Card>
          </div>
        </Section>

        <Section title={t('financeDash.secTop')} subtitle={`${t('financeDash.secTopSub')} (${t('financeDash.inEgp')})`}>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {([['topTeachers', x.topTeachers], ['topCourses', x.topCourses]] as const).map(([k, rows]) => (
              <Card key={k}><CardContent className="p-0">
                <div className="border-b px-4 py-3 text-sm font-semibold">{t(`financeDash.${k}`)}</div>
                {rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">{t('financeDash.noData')}</p> : (
                  <>
                    <div className="px-2 pt-3" dir="ltr" style={{ height: rows.length * 34 + 24 }}>
                      <ResponsiveContainer width="100%" height="100%"><BarChart data={rows.map((r, i) => ({ short: `${i + 1}. ${r.name.length > 13 ? r.name.slice(0, 12) + '…' : r.name}`, v: r.revenue, name: r.name }))} layout="vertical" margin={{ left: 0, right: 12, top: 0, bottom: 0 }}>
                        <XAxis type="number" hide /><YAxis type="category" dataKey="short" fontSize={11} width={96} axisLine={false} tickLine={false} interval={0} />
                        <Tooltip formatter={(v) => mn(Number(v))} labelFormatter={(_, p) => (p && p[0] ? String((p[0].payload as { name: string }).name) : '')} />
                        <Bar dataKey="v" fill={k === 'topTeachers' ? '#0369a1' : '#0f766e'} radius={[0, 4, 4, 0]} barSize={16} />
                      </BarChart></ResponsiveContainer>
                    </div>
                    <div className="grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] gap-x-3 border-y bg-muted/50 px-4 py-2 text-xs font-semibold text-muted-foreground"><span>#</span><span>{t(`financeDash.${k}`)}</span><span className="text-end">{t('financeDash.colOrders')}</span><span className="text-end">{t('financeDash.colRevenue')}</span></div>
                    {rows.map((r, i) => (
                      <div key={i} className="grid grid-cols-[2rem_minmax(0,1fr)_auto_auto] items-center gap-x-3 border-b px-4 py-2.5 text-sm last:border-b-0"><span className="text-xs font-semibold text-muted-foreground">{i + 1}</span><span className="min-w-0 break-words font-medium">{r.name}</span><span className="text-end tabular-nums">{num(r.count)}</span><span className="text-end font-semibold tabular-nums">{mn(r.revenue)}</span></div>))}
                  </>
                )}
              </CardContent></Card>
            ))}
          </div>
        </Section>
        </div>
      </div>
    );
  };

  const gatewayDialog = (
    <Dialog open={gatewayOpen} onOpenChange={setGatewayOpen}>
      <DialogContent className="max-w-lg" dir="rtl">
        <DialogHeader>
          <DialogTitle>{t('financeDash.c_fees')}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={gatewayMonth ?? 'all'}
            onChange={(e) => setGatewayMonth(e.target.value === 'all' ? null : Number(e.target.value))}
            className="h-9 rounded-lg border bg-card px-2 text-xs"
            aria-label="الشهر"
          >
            <option value="all">السنة كاملة</option>
            {['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'].map((m, i) => (
              <option key={m} value={i + 1}>{m}</option>
            ))}
          </select>
          <select
            value={gatewayYear}
            onChange={(e) => setGatewayYear(Number(e.target.value))}
            className="h-9 rounded-lg border bg-card px-2 text-xs"
            aria-label="السنة"
          >
            {Array.from({ length: 5 }, (_, i) => today0.getFullYear() - i).map((y) => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
          <span className="text-[11px] text-muted-foreground">
            {gatewayMonth === null ? `كل ${gatewayYear}` : `${gatewayYear}-${String(gatewayMonth).padStart(2, '0')}`}
          </span>
        </div>
        {gatewayByPeriod[gatewayKey] === undefined ? (
          <p className="py-6 text-center text-sm text-muted-foreground">…</p>
        ) : gatewayByPeriod[gatewayKey] === null ? (
          <p className="py-6 text-center text-sm text-destructive">تعذّر تحميل بيانات البوابات</p>
        ) : gatewayByPeriod[gatewayKey]!.byGateway.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('financeDash.noData')}</p>
        ) : (
          <div className="space-y-2">
            {gatewayByPeriod[gatewayKey]!.byGateway
              .slice()
              .sort((a, b) => b.fees - a.fees)
              .map((g) => (
                <div key={g.name} className="rounded-lg border p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium text-foreground">{g.name || t('financeDash.na')}</span>
                    <span className="shrink-0 text-lg font-semibold tabular-nums text-teal-800 dark:text-teal-300" dir="ltr">{mn(g.fees)}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                    <span>{t('financeDash.t_gross')}: <span className="tabular-nums" dir="ltr">{mn(g.gross)}</span></span>
                    <span>{t('financeDash.colRefunded')}: <span className="tabular-nums" dir="ltr">{num(g.refunded)}</span></span>
                    <span>{t('financeDash.colOrders')}: <span className="tabular-nums">{num(g.count)}</span></span>
                  </div>
                </div>
              ))}
            <div className="flex items-center justify-between border-t pt-2 text-sm">
              <span className="font-medium">الإجمالي</span>
              <span className="font-semibold tabular-nums text-teal-800 dark:text-teal-300" dir="ltr">{mn(gatewayByPeriod[gatewayKey]!.total)}</span>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );

  const marginDialog = (
    <Dialog open={marginOpen} onOpenChange={setMarginOpen}>
        <DialogContent className="sm:max-w-2xl" dir="rtl">
          <DialogHeader>
            <DialogTitle>{t('financeDash.m_marginTrend')}</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">{t('financeDash.m_moneyHint')}</p>
          {marginTrend.length === 0 ? <p className="text-sm text-muted-foreground py-6 text-center">{t('financeDash.noData')}</p> : (<>
            <p className="mb-1 text-xs text-muted-foreground">{t('financeDash.m_hint')}</p>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
              <Button size="sm" variant="outline" onClick={() => mZoomBy(0.8)}>{t('financeDash.m_zoomIn')}</Button>
              <Button size="sm" variant="outline" onClick={() => mZoomBy(1.25)}>{t('financeDash.m_zoomOut')}</Button>
              <Button size="sm" variant="outline" onClick={() => setMZoom(null)} disabled={!mZoom}>{t('financeDash.m_reset')}</Button>
              <Button size="sm" variant="outline" onClick={() => setMZero((z) => !z)}>{t(mZero ? 'financeDash.m_axisAuto' : 'financeDash.m_axisZero')}</Button>
              {mRange && <span className="text-muted-foreground tabular-nums" dir="ltr">{t('financeDash.m_range')}: {mRange.min.toFixed(2)}% – {mRange.max.toFixed(2)}%</span>}
            </div>
            <div ref={mWrapRef} className="h-72 touch-none select-none" dir="ltr" onPointerDown={mOnPointerDown} onPointerMove={mOnPointerMove} onPointerUp={mOnPointerUp} onPointerCancel={mOnPointerUp}><ResponsiveContainer width="100%" height="100%"><ComposedChart data={mView}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="key" fontSize={11} minTickGap={40} /><YAxis yAxisId="pct" fontSize={11} width={52} unit="%" domain={mZero ? [0, 100] : ['auto', 'auto']} /><YAxis yAxisId="money" orientation="right" fontSize={11} width={62} domain={['auto', 'auto']} tickFormatter={(v) => num(Number(v))} /><ReferenceLine yAxisId="pct" y={0} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" strokeOpacity={0.6} /><Tooltip labelFormatter={(_, payload) => (payload?.[0]?.payload as { full?: string } | undefined)?.full ?? ''} formatter={(v, name) => (name === t('financeDash.m_profitLine') ? `${mn(Number(v))} ${t('financeDash.egp')}` : (v == null ? t('financeDash.m_undefined') : `${Number(v).toFixed(2)}%`))} /><Legend wrapperStyle={{ fontSize: 11 }} /><Line yAxisId="pct" type="monotone" dataKey="margin" name={t('financeDash.s_margin')} stroke="#0284c7" strokeWidth={2.5} dot={{ r: 3 }} connectNulls={false} isAnimationActive={false} /><Line yAxisId="money" type="monotone" dataKey="profit" name={t('financeDash.m_profitLine')} stroke="#94a3b8" strokeWidth={1.5} strokeDasharray="5 4" dot={{ r: 2 }} isAnimationActive={false} /></ComposedChart></ResponsiveContainer></div>
            {mLast && <p className="mt-2 text-xs text-muted-foreground tabular-nums break-words">{t('financeDash.m_last')}: {mLast.full} — {t('financeDash.s_margin')}: {mLast.margin == null ? t('financeDash.m_undefined') : `${mLast.margin.toFixed(2)}%`} · {t('financeDash.m_profitLine')}: <span dir="ltr">{mn(mLast.profit)} {t('financeDash.egp')}</span></p>}
          </>)}
        </DialogContent>
    </Dialog>
  );

  return (<div className="space-y-6" dir={direction}>{header}{tabsBar}{periodBar}{body()}{confirmDialog}{gatewayDialog}
      {marginDialog}</div>);
}
