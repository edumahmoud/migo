'use client';

/**
 * Agent Portal — v114
 *
 * Sections (sidebar-controlled):
 *   1. search      — search student by code → details + pending orders + subscriptions
 *   2. pending     — all pending orders for this agent's teacher
 *   3. students    — quick student search
 *   4. settings    — agent profile + Teacher View (filtered by allowed_sections)
 *
 * v114 changes:
 *   - Settings section now exposes a "Teacher View" sub-view that lets the
 *     agent navigate the teacher's own dashboard sections (subjects,
 *     summaries, students, tracking, financialManagement, pendingOrders,
 *     chat, etc.). Visible sections are filtered by the per-agent
 *     allowed_sections config (NULL = all allowed).
 *   - All 4 base sections (search/pending/students/settings) remain
 *     ALWAYS accessible to active agents — the teacher can only restrict
 *     access to the TEACHER's sections shown in the profile's Teacher View.
 *
 * No duplicate sections. No SUB-XXXX references. No PaymentCodeSearchBox.
 */

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Loader2, Ban, BadgeCheck, Clock, RefreshCw, Search, Users,
  Settings, Inbox, BookOpen,
  LayoutDashboard, FileText, Database, DollarSign,
  Activity, Video, FolderOpen, ListTodo, Calendar as CalendarIcon,
  ShieldAlert, TrendingUp, Bell, Package, ChevronRight, ChevronDown,
  AlertCircle, Gift, PauseCircle, XCircle, CheckCircle2,
  LogOut, Power, Eye,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { supabase } from '@/lib/supabase';
import { useAuthStore } from '@/stores/auth-store';
import { useTranslations } from '@/i18n/use-translations';
import AgentStudentSuspendDialog from '@/components/agent/agent-student-suspend-dialog';
import MascotLoader from '@/components/shared/mascot-loader';

// ─── Types ───
interface StudentResult {
  student: {
    id: string; email: string; name: string | null; username: string | null;
    student_code: string | null; account_status: string | null; created_at: string;
  };
  subscriptions: Array<{
    id: string; subject_id: string; status: string;
    current_period_end: string | null;
    // v132fix: fields returned by the API but were missing from the interface.
    enrollment_method?: string;
    monthly_price?: number | null;
    current_period_start?: string | null;
    // v132fix: actual plan info from the latest paid order.
    plan_duration_days?: number | null;
    period_label?: string | null;
    period_type?: string | null;
    subject: { id: string; name: string; is_paused?: boolean; price?: number | null } | null;
  }>;
  pending_orders: Array<{
    id: string; subject_id: string; amount: number; currency: string;
    status: string; created_at: string; provider_order_ref: string | null;
    // v121: add v88 fees-on-top fields
    base_amount?: number | null;
    fees_total?: number | null;
    grand_total?: number | null;
    // v123: add checkout_session_id
    checkout_session_id?: string | null;
    // v126: add plan_duration_days
    plan_duration_days?: number | null;
    subject: { id: string; name: string; price?: number } | null;
  }>;
}

interface PendingOrder {
  id: string; subject_id: string; amount: number; currency: string;
  status: string; created_at: string; provider_order_ref: string | null;
  // v121: add v88 fees-on-top fields (returned by /api/agent/orders since v117)
  base_amount?: number | null;
  fees_total?: number | null;
  grand_total?: number | null;
  // v123: add checkout_session_id for multi-checkout session detection
  checkout_session_id?: string | null;
  // v126: add plan_duration_days for free plan duration display
  plan_duration_days?: number | null;
  student: { id: string; name: string | null; email: string; student_code: string | null } | null;
  subject: { id: string; name: string; price?: number } | null;
}

interface AgentSelf {
  id: string;
  display_name: string | null;
  kind: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  source_id: string | null;
  allowed_sections: string[] | null;
}

interface TeacherInfo {
  id: string;
  name: string | null;
  email: string | null;
  // v130: ban status — used to show suspended-teacher modal
  is_banned?: boolean;
  ban_reason?: string | null;
}

// v132: Top-level agent sections. Each one is a separate sidebar entry.
// The teacher controls which sections the agent can access via
// `allowed_sections` on the registration_agents table.
//   NULL  → all 9 sections allowed
//   [...] → only the listed sections
//   []    → only profile (no agent sections)
//
// `search` and `pendingOrders` are NOT teacher sections in the old sense —
// they are the agent's primary operational tools. They are included here
// so the teacher can also revoke them if needed (e.g., a finance-only
// agent who doesn't deal with student search or pending orders).
const AGENT_SECTION_DEFS: Array<{
  id: string;
  label: string;
  icon: React.ReactNode;
}> = [
  { id: 'search',               label: 'regAgents.section.search.label',  icon: <Search className="h-5 w-5" /> },
  { id: 'pendingOrders',         label: 'regAgents.section.pendingOrders.label', icon: <Clock className="h-5 w-5" /> },
  { id: 'dashboard',            label: 'regAgents.section.dashboard.label',        icon: <LayoutDashboard className="h-5 w-5" /> },
  { id: 'subjects',             label: 'regAgents.section.subjects.label',       icon: <BookOpen className="h-5 w-5" /> },
  { id: 'students',             label: 'regAgents.section.students.label',         icon: <Users className="h-5 w-5" /> },
  { id: 'tracking',             label: 'regAgents.section.tracking.label',    icon: <Activity className="h-5 w-5" /> },
  { id: 'financialManagement',  label: 'regAgents.section.financialManagement.label', icon: <DollarSign className="h-5 w-5" /> },
  { id: 'calendar',             label: 'regAgents.section.calendar.label',        icon: <CalendarIcon className="h-5 w-5" /> },
  { id: 'reports',              label: 'regAgents.section.reports.label',       icon: <ShieldAlert className="h-5 w-5" /> },
];

// v132: all sections are top-level now — no more "teacherView" wrapper.
// The `pending` section id is kept as an alias for `pendingOrders` for
// backward compatibility with any persisted state.
type AgentSection =
  | 'search'
  | 'pendingOrders'
  | 'pending'
  | 'dashboard'
  | 'subjects'
  | 'students'
  | 'tracking'
  | 'financialManagement'
  | 'calendar'
  | 'reports';

export default function AgentPortal({
  activeSection = 'search',
  onSectionChange,
}: {
  activeSection?: string;
  onSectionChange?: (s: string) => void;
}) {
  const { t, direction, isRTL } = useTranslations();
  const { signOut } = useAuthStore();
  const [searchCode, setSearchCode] = useState('');
  const [searching, setSearching] = useState(false);
  const [studentResult, setStudentResult] = useState<StudentResult | null>(null);
  // v116: student performance view — when the agent clicks "عرض الأداء"
  // on a searched student, this state is set + the search section switches
  // to showing the full performance data instead of the basic search results.
  const [viewingStudentId, setViewingStudentId] = useState<string | null>(null);
  const [viewingStudentName, setViewingStudentName] = useState<string>('');
  const [actioningOrderId, setActioningOrderId] = useState<string | null>(null);
  const [pendingOrders, setPendingOrders] = useState<PendingOrder[]>([]);
  const [pendingLoading, setPendingLoading] = useState(false);
  const [self, setSelf] = useState<AgentSelf | null>(null);
  const [teacher, setTeacher] = useState<TeacherInfo | null>(null);
  const [selfError, setSelfError] = useState<string | null>(null);
  // v130: suspended-teacher modal state. When the teacher is banned, we show
  // a non-dismissible modal on portal mount explaining the agent can't act.
  const [teacherSuspended, setTeacherSuspended] = useState(false);
  const [suspendedTeacherName, setSuspendedTeacherName] = useState<string>('');
  const [suspendedReason, setSuspendedReason] = useState<string | null>(null);
  const [checkingSuspension, setCheckingSuspension] = useState(true);
  // v115: agent suspend/activate dialog state. Tracks which student is being
  // suspended/activated + the subjects available for selection (the student's
  // enrolled subjects in this agent's teacher's courses).
  const [suspendStudentId, setSuspendStudentId] = useState<string | null>(null);
  const [suspendStudentName, setSuspendStudentName] = useState<string>('');
  const [suspendSubjects, setSuspendSubjects] = useState<Array<{ id: string; name: string }>>([]);
  // v131: active suspensions fetched for the searched student — shown in
  // search results (collapsible card with per-row reactivate button).
  // Fetched via the server endpoint /api/agent/students/[id]/suspensions
  // (NOT the browser supabase client — RLS on `subjects` blocks the
  // agent from resolving subject names client-side because the agent's
  // auth.uid() != the teacher's id).
  const [studentSuspendedSubjects, setStudentSuspendedSubjects] = useState<Array<{
    id: string; subject_id: string; subject_name: string; reason: string | null;
    suspended_at: string; expires_at: string | null;
  }>>([]);
  // v132: per-row reactivation loading state. (suspensionsExpanded
  // removed — the Tabs component handles show/hide now.)
  const [reactivatingSubjectId, setReactivatingSubjectId] = useState<string | null>(null);
  // v132: removed teacherViewSection state — sections are top-level now.
  const { confirmDialog, confirm } = useConfirmDialog();

  // ─── Fetch agent profile (for allowed_sections + display) ───
  // Surface real errors instead of silently swallowing, so the user
  // sees the actual reason (e.g., "agent not active", "agent not found")
  // in the SettingsSection UI rather than an infinite spinner.
  const fetchSelf = useCallback(async () => {
    setSelfError(null);
    try {
      const res = await fetch('/api/agent/me', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (json.success) {
        setSelf(json.agent as AgentSelf);
        setTeacher(json.teacher as TeacherInfo | null);
      } else {
        const err = json.error || t('agentPortal.loadAgentFailed');
        setSelfError(err);
        setSelf(null);
        setTeacher(null);
        // Also toast the error so the user notices immediately on first load.
        toast.error(err);
      }
    } catch (err) {
      const msg = err instanceof Error
        ? t('agentPortal.serverUnreachableWithError', { message: err.message })
        : t('agentPortal.serverUnreachable');
      setSelfError(msg);
      setSelf(null);
      toast.error(msg);
    }
  }, []);

  // v132: fetch /api/agent/me LAZILY — only when the user opens a
  // teacher-data section (dashboard, subjects, students, tracking,
  // financialManagement, calendar, reports). The search and
  // pendingOrders sections don't need the agent profile.
  const TEACHER_DATA_SECTIONS = ['dashboard', 'subjects', 'students', 'tracking', 'financialManagement', 'calendar', 'reports'];
  useEffect(() => {
    if (!TEACHER_DATA_SECTIONS.includes(activeSection)) return;
    // Only fetch when self is null (first open) — avoids refetching.
    if (self !== null || selfError !== null) return;
    fetchSelf();
  }, [activeSection, self, selfError, fetchSelf]);

  // v130: Check on mount whether the teacher is banned/suspended.
  // This runs IMMEDIATELY (not lazily) because the suspended-teacher modal
  // must appear regardless of which section the agent is on.
  // Reuses /api/agent/me (which now returns teacher.is_banned).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/agent/me', { headers: await getCachedAuthHeaders() });
        const json = await res.json();
        if (cancelled) return;
        if (json.success && json.teacher) {
          const teacherInfo = json.teacher as TeacherInfo;
          if (teacherInfo.is_banned) {
            setTeacherSuspended(true);
            setSuspendedTeacherName(teacherInfo.name || t('agentPortal.teacherFallback'));
            setSuspendedReason(teacherInfo.ban_reason || null);
          }
        }
      } catch {
        // Non-fatal — if the check fails, the agent can still use the portal.
        // The ban check will retry on next mount.
      } finally {
        if (!cancelled) setCheckingSuspension(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // ─── Search student by code ───
  const searchStudent = async () => {
    if (!searchCode.trim()) { toast.error(t('agentPortal.enterStudentCode')); return; }
    setSearching(true);
    setStudentResult(null);
    try {
      const res = await fetch('/api/agent/search-student', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ studentCode: searchCode.trim() }),
      });
      const json = await res.json();
      if (json.success) {
        setStudentResult(json);
        // v131: fetch active suspensions for this student so the
        // collapsible card shows real-time data after each search.
        if (json.student?.id) fetchStudentSuspensions(json.student.id);
      }
      else { toast.error(json.error || t('agentPortal.studentNotFound')); }
    } catch { toast.error(t('agentPortal.unexpectedError')); }
    finally { setSearching(false); }
  };

  // v131: Fetch active suspensions via the server endpoint (NOT the
  // browser supabase client). The previous client-side query was subject
  // to RLS on `subjects` (which requires `teacher_id = auth.uid()`) —
  // since the agent's auth.uid() is their own user id (not the teacher's),
  // the subject name lookup returned an empty list and the UI showed
  // "مقرر غير معروف" for every suspension. The server endpoint uses the
  // service role to bypass RLS and resolves the subject name server-side.
  const fetchStudentSuspensions = useCallback(async (studentId: string) => {
    try {
      const res = await fetch(
        `/api/agent/students/${studentId}/suspensions`,
        { headers: await getCachedAuthHeaders() },
      );
      const json = await res.json();
      if (!json.success) {
        setStudentSuspendedSubjects([]);
        return;
      }
      const list = (json.suspensions ?? []) as Array<{
        id: string;
        subject_id: string;
        subject_name: string;
        reason: string | null;
        suspended_at: string;
        expires_at: string | null;
      }>;
      setStudentSuspendedSubjects(list);
    } catch {
      setStudentSuspendedSubjects([]);
    }
  }, []);

  // v131: Reactivate a single suspended subject. Calls the same
  // /activate endpoint used by the dialog's "lift all" flow, but for
  // one subject_id at a time. On success, refetches the suspensions
  // list so the row disappears immediately.
  const reactivateSubject = async (subjectId: string, subjectName: string) => {
    if (!studentResult?.student?.id || reactivatingSubjectId) return;
    const ok = await confirm({
      title: t('agentPortal.reactivateTitle'),
      description: t('agentPortal.reactivateDesc', { name: subjectName }),
      confirmLabel: t('agentPortal.reactivateLabel'), cancelLabel: t('agentPortal.cancelLabel'),
    });
    if (!ok) return;
    setReactivatingSubjectId(subjectId);
    try {
      const res = await fetch(
        `/api/agent/students/${studentResult.student.id}/activate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
          body: JSON.stringify({ subjectId }),
        },
      );
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('agentPortal.liftFailed'));
        return;
      }
      toast.success(t('agentPortal.liftSuccess', { name: subjectName }));
      await fetchStudentSuspensions(studentResult.student.id);
    } catch {
      toast.error(t('agentPortal.unexpectedError'));
    } finally {
      setReactivatingSubjectId(null);
    }
  };

  // ─── Activate order ───
  const activateOrder = async (orderId: string) => {
    if (actioningOrderId) return;
    const ok = await confirm({
      title: t('agentPortal.activateTitle'),
      description: t('agentPortal.activateDesc'),
      confirmLabel: t('agentPortal.activateLabel'), cancelLabel: t('agentPortal.cancelLabel'),
    });
    if (!ok) return;
    setActioningOrderId(orderId);
    try {
      const res = await fetch('/api/agent/subscriptions/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ orderId }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('agentPortal.activateSuccess'));
        if (searchCode.trim()) searchStudent();
        fetchPendingOrders();
      } else { toast.error(json.error || t('agentPortal.activateFailed')); }
    } catch { toast.error(t('agentPortal.genericError')); }
    finally { setActioningOrderId(null); }
  };

  // ─── Cancel order ───
  const cancelOrder = async (orderId: string) => {
    if (actioningOrderId) return;
    const ok = await confirm({
      title: t('agentPortal.cancelOrderTitle'),
      description: t('agentPortal.cancelOrderDesc'),
      confirmLabel: t('agentPortal.cancelOrderLabel'), cancelLabel: t('agentPortal.cancelLabel'), variant: 'destructive',
    });
    if (!ok) return;
    setActioningOrderId(orderId);
    try {
      const res = await fetch(`/api/agent/orders/${orderId}/cancel`, {
        method: 'POST', headers: { ...(await getCachedAuthHeaders()) },
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('agentPortal.cancelSuccess'));
        if (searchCode.trim()) searchStudent();
        fetchPendingOrders();
      } else { toast.error(json.error || t('agentPortal.cancelFailed')); }
    } catch { toast.error(t('agentPortal.genericError')); }
    finally { setActioningOrderId(null); }
  };

  // ─── Fetch all pending orders (agent-scoped endpoint) ───
  // Note: we use /api/agent/orders (requireAgent) — /api/teacher/orders
  // rejects the registration_agent role.
  const fetchPendingOrders = useCallback(async () => {
    setPendingLoading(true);
    try {
      const res = await fetch('/api/agent/orders', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (json.success) { setPendingOrders(json.orders ?? []); }
      else {
        // Surface real errors instead of silently swallowing.
        toast.error(json.error || t('agentPortal.fetchOrdersFailed'));
        setPendingOrders([]);
      }
    } catch {
      toast.error(t('agentPortal.fetchOrdersServerError'));
      setPendingOrders([]);
    } finally { setPendingLoading(false); }
  }, []);

  useEffect(() => {
    // v132: `pendingOrders` is the canonical id; `pending` is a
    // backward-compat alias.
    if (activeSection === 'pendingOrders' || activeSection === 'pending') {
      fetchPendingOrders();
    }
  }, [activeSection, fetchPendingOrders]);

  // ─── Format helpers ───
  const formatDate = (iso: string) => {
    try { return new Date(iso).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
  };

  // ─── Resolve payment_order_id (no SUB-XXXX) ───
  const INTERNAL_PREFIXES = ['order_', 'free_', 'manual_', 'force_', 'backfill_', 'verify_', 'gateway_', 'internal:', 'redirect_', 'timefallback_', 'pi_test_', 'pi_live_'];
  const resolveOrderId = (ref: string | null | undefined): string => {
    if (!ref) return '—';
    if (INTERNAL_PREFIXES.some(p => ref.startsWith(p))) return '—';
    return ref;
  };

  // v123: build a map of checkout_session_id → first order's provider_order_ref.
  // This lets us show "تم الدفع" for ALL orders in a multi-checkout session,
  // even those that don't have their own provider_order_ref.
  const sessionFirstRefMap = useMemo(() => {
    const m = new Map<string, string | null>();
    // From pendingOrders
    for (const o of pendingOrders) {
      if (o.checkout_session_id) {
        const hasOwnRef = !!o.provider_order_ref &&
          o.provider_order_ref.length > 5 &&
          !o.provider_order_ref.startsWith('order_') &&
          !o.provider_order_ref.startsWith('free_');
        if (hasOwnRef && !m.has(o.checkout_session_id)) {
          m.set(o.checkout_session_id, o.provider_order_ref);
        }
      }
    }
    // From studentResult.pending_orders
    if (studentResult?.pending_orders) {
      for (const o of studentResult.pending_orders) {
        if (o.checkout_session_id) {
          const hasOwnRef = !!o.provider_order_ref &&
            o.provider_order_ref.length > 5 &&
            !o.provider_order_ref.startsWith('order_') &&
            !o.provider_order_ref.startsWith('free_');
          if (hasOwnRef && !m.has(o.checkout_session_id)) {
            m.set(o.checkout_session_id, o.provider_order_ref);
          }
        }
      }
    }
    return m;
  }, [pendingOrders, studentResult]);

  // ─── Format price display ───
  // v123: show base_amount (أصل سعر المقرر) + fees (النسب) = grand_total
  // in a clean vertical layout. For free orders, show "مجاني" badge.
  const renderPriceBlock = (
    baseAmount: number | undefined | null,
    feesTotal: number | undefined | null,
    amount: number,
    currency: string,
  ) => {
    const isFree = !amount || amount === 0;

    if (isFree) {
      return (
        <Badge variant="outline" className="text-[10px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
          <Gift className="h-3 w-3 me-1" />
          {t('agentPortal.free')}
        </Badge>
      );
    }

    const base = baseAmount != null ? Number(baseAmount) : null;
    const fees = feesTotal != null ? Number(feesTotal) : null;
    const grand = Number(amount);

    // If we have the breakdown, show it cleanly: base + fees = total
    if (base !== null && fees !== null && fees > 0) {
      return (
        <div className="flex flex-col items-end gap-0.5">
          <span className="text-[9px] text-muted-foreground font-mono">
            {t('agentPortal.basePlusFees', { base: base.toFixed(2), fees: fees.toFixed(2) })}
          </span>
          <span className="text-xs font-medium text-emerald-700 dark:text-foreground font-mono">
            {grand.toFixed(2)} {currency}
          </span>
        </div>
      );
    }

    // No breakdown available — just show the total
    return (
      <span className="text-xs font-medium text-emerald-700 dark:text-foreground font-mono">
        {grand.toFixed(2)} {currency}
      </span>
    );
  };

  // ─── Format payment status badge ───
  // v123: shows whether the student has already paid on Paymob (but the
  // webhook hasn't activated the subscription yet) or hasn't paid yet.
  // For multi-checkout sessions: ALL orders in the session are considered
  // "paid" if the FIRST order has provider_order_ref (Paymob ID), even if
  // the other orders don't have their own provider_order_ref.
  // v126: for FREE orders, show "مجاني" badge + plan duration + timestamp.
  // Shows: badge + payment reference number + timestamp.
  const renderPaymentStatus = (
    order: {
      provider_order_ref: string | null;
      checkout_session_id?: string | null;
      created_at: string;
      amount: number;
      plan_duration_days?: number | null;
    },
    sessionFirstOrderRef?: string | null,
  ) => {
    const isFree = !order.amount || order.amount === 0;

    // v126: for free orders, show "مجاني" badge + duration + timestamp
    if (isFree) {
      const timestamp = new Date(order.created_at).toLocaleString('ar-EG', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      });
      // v127: use actual days for custom durations (e.g., 3 days ≠ شهري)
      const durationDays = order.plan_duration_days ?? 30;
      const durationLabel = durationDays >= 365 ? t('agentPortal.durYearly') :
        durationDays >= 120 ? t('agentPortal.durTerm') :
        durationDays >= 60 ? t('agentPortal.durTwoTerms') :
        durationDays === 30 ? t('agentPortal.durMonthly') :
        t('agentPortal.durDays', { count: durationDays });
      return (
        <div className="flex flex-col items-end gap-0.5">
          <Badge variant="outline" className="text-[9px] border-sky-400 text-sky-700 bg-sky-50 dark:text-foreground dark:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border">
            <Gift className="h-2.5 w-2.5 me-0.5" />
            {t('agentPortal.freeWithDuration', { duration: durationLabel })}
          </Badge>
          <span className="text-[9px] text-muted-foreground">{timestamp}</span>
        </div>
      );
    }

    // Check if THIS order has a real Paymob ref
    const hasOwnRef = !!order.provider_order_ref &&
      order.provider_order_ref.length > 5 &&
      !order.provider_order_ref.startsWith('order_') &&
      !order.provider_order_ref.startsWith('free_');

    // Check if this order is part of a session where the FIRST order
    // has a Paymob ref (meaning the student paid for the whole session)
    const hasSessionRef = !!order.checkout_session_id &&
      !!sessionFirstOrderRef &&
      sessionFirstOrderRef.length > 5 &&
      !sessionFirstOrderRef.startsWith('order_') &&
      !sessionFirstOrderRef.startsWith('free_');

    const paymentInitiated = hasOwnRef || hasSessionRef;

    if (paymentInitiated) {
      // Student paid on Paymob — show payment ref + timestamp
      const ref = hasOwnRef ? order.provider_order_ref! : sessionFirstOrderRef!;
      const refLabel = hasOwnRef ? t('agentPortal.txRef') : t('agentPortal.txRefSession');
      const timestamp = new Date(order.created_at).toLocaleString('ar-EG', {
        day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
      });
      return (
        <div className="flex flex-col items-end gap-0.5">
          <Badge variant="outline" className="text-[9px] border-emerald-400 text-emerald-700 bg-emerald-50 dark:text-foreground dark:bg-emerald-500/15 dark:bg-white/10 dark:border dark:border-border">
            <CheckCircle2 className="h-2.5 w-2.5 me-0.5" />
            {t('agentPortal.paid')}
          </Badge>
          <span className="text-[9px] text-muted-foreground font-mono" dir="ltr" title={ref}>
            {refLabel}: {ref.length > 18 ? ref.slice(0, 18) + '…' : ref}
          </span>
          <span className="text-[9px] text-muted-foreground">{timestamp}</span>
        </div>
      );
    }

    // Not yet paid
    return (
      <Badge variant="outline" className="text-[9px] border-amber-400 text-amber-700 bg-amber-50 dark:text-foreground dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border">
        <Clock className="h-2.5 w-2.5 me-0.5" />
        {t('agentPortal.awaitingPayment')}
      </Badge>
    );
  };

  // ─── Allowed agent sections (filtered by per-agent config) ───
  // v132: AGENT_SECTION_DEFS replaces the old TEACHER_SECTION_DEFS.
  // `self.allowed_sections` is the same JSONB column on registration_agents.
  const visibleAgentSections = useMemo(() => {
    if (!self?.allowed_sections) return AGENT_SECTION_DEFS;
    return AGENT_SECTION_DEFS.filter(def => self.allowed_sections!.includes(def.id));
  }, [self]);

  // v132: removed the teacherViewSection reset effect — sections are
  // now top-level sidebar entries, so there is no "drill-down" stage
  // to reset.

  return (
    <div className="space-y-4 p-3 sm:p-6 max-w-4xl mx-auto" dir={direction}>
      {confirmDialog}

      {/* ════════ v130: Suspended-teacher full-screen block ════════ */}
      {/* If the teacher is banned, the agent sees a full-screen blocked page
          (similar to the banned-user overlay) with a sign-out button.
          The agent CANNOT use the portal at all while the teacher is suspended. */}
      {teacherSuspended && !checkingSuspension && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-background/95 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-card shadow-2xl overflow-hidden">
            {/* Header */}
            <div className="bg-gradient-to-l from-rose-500 to-rose-600 p-6 text-center dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
              <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-white/20 mb-4">
                <Ban className="h-10 w-10 text-white" />
              </div>
              <h2 className="text-2xl font-bold text-white">{t('agentPortal.suspendedTitle')}</h2>
              <p className="text-rose-100 mt-2 text-sm">
                {t('agentPortal.teacherLine', { name: suspendedTeacherName })}
              </p>
            </div>

            {/* Body */}
            <div className="p-6 space-y-4">
              {/* Ban reason */}
              {suspendedReason && (
                <div className="rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 p-4">
                  <p className="text-sm font-medium text-rose-700 dark:text-rose-300 mb-1">{t('agentPortal.suspensionReason')}</p>
                  <p className="text-sm text-rose-600 dark:text-rose-300">{suspendedReason}</p>
                </div>
              )}

              {/* Explanation */}
              <div className="rounded-lg bg-muted/50 dark:bg-muted/20 border p-4">
                <div className="flex items-center gap-3">
                  <ShieldAlert className="h-5 w-5 text-rose-500 shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-foreground">{t('agentPortal.portalBlocked')}</p>
                    <p className="text-xs text-muted-foreground mt-1">
                      {t('agentPortal.portalBlockedDesc')}
                    </p>
                  </div>
                </div>
              </div>

              {/* Restrictions list */}
              <div className="rounded-lg bg-muted/30 dark:bg-muted/10 border p-4">
                <p className="text-sm font-medium text-foreground mb-2">{t('agentPortal.restrictionsTitle')}</p>
                <ul className="space-y-1.5">
                  <li className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400 shrink-0" />
                    {t('agentPortal.restriction1')}
                  </li>
                  <li className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400 shrink-0" />
                    {t('agentPortal.restriction2')}
                  </li>
                  <li className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400 shrink-0" />
                    {t('agentPortal.restriction3')}
                  </li>
                  <li className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400 shrink-0" />
                    {t('agentPortal.restriction4')}
                  </li>
                </ul>
              </div>

              {/* Sign out button */}
              <button
                onClick={() => signOut()}
                className="flex items-center justify-center gap-2 w-full rounded-lg border border-rose-200 dark:border-rose-500/30 bg-rose-50 dark:bg-rose-500/15 px-4 py-3 text-sm font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/30 transition-colors"
              >
                <LogOut className="h-4 w-4" />
                {t('agentPortal.signOut')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* v130: While checking suspension status, show a loading spinner
          instead of the portal content. This prevents the portal from
          flashing briefly before the ban screen appears. */}
      {checkingSuspension && (
        <div className="flex items-center justify-center py-24">
          <MascotLoader kind="book" size={96} />
        </div>
      )}

      {/* If teacher is NOT suspended AND check is done, render the portal normally */}
      {!teacherSuspended && !checkingSuspension && (
        <>
      {/* ════════ Section: SEARCH ════════ */}
      {activeSection === 'search' && (
        <>
          <header className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-sky-600 to-teal-500 flex items-center justify-center shadow-lg shrink-0 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
              <Search className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold">{t('agentPortal.portalTitle')}</h1>
              <p className="text-sm text-muted-foreground">{t('agentPortal.portalSubtitle')}</p>
            </div>
          </header>

          {/* Search bar */}
          <Card>
            <CardContent className="p-3">
              <div className="flex gap-2">
                <Input
                  type="text"
                  value={searchCode}
                  onChange={(e) => setSearchCode(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !searching) searchStudent(); }}
                  placeholder={t('agentPortal.studentCodePlaceholder')}
                  className="flex-1"
                  dir="ltr"
                />
                <Button onClick={searchStudent} disabled={searching || !searchCode.trim()}>
                  {searching ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  {t('agentPortal.search')}
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Search results OR student performance view */}
          {viewingStudentId ? (
            <StudentPerformanceView
              studentId={viewingStudentId}
              studentName={viewingStudentName}
              onBack={() => { setViewingStudentId(null); setViewingStudentName(''); }}
            />
          ) : studentResult && (
            <div className="space-y-3">
              {/* Student info */}
              <Card>
                <CardContent className="p-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="min-w-0 flex-1">
                      <p className="font-bold truncate">{studentResult.student.name ?? '—'}</p>
                      <p className="text-xs text-muted-foreground truncate">{studentResult.student.email}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 flex-wrap">
                      <Badge variant={studentResult.student.account_status === 'active' ? 'default' : 'secondary'}>
                        {studentResult.student.account_status === 'active' ? t('agentPortal.statusActive') : t('agentPortal.statusPendingActivation')}
                      </Badge>
                      {/* v116 (C7): hide the suspend/activate button entirely when
                          the student has NO subjects (no enrollments + no pending
                          orders). Before this fix, the button always showed →
                          opening the dialog left the agent with an empty subject
                          dropdown + the awkward "لا توجد مقررات متاحة" message. */}
                      {(() => {
                        const enrolled = (studentResult.subscriptions ?? [])
                          .map(s => s.subject)
                          .filter((s): s is { id: string; name: string } => !!s && !!s.id && !!s.name);
                        const pendingSubjects = (studentResult.pending_orders ?? [])
                          .map(o => o.subject)
                          .filter((s): s is { id: string; name: string } => !!s && !!s.id && !!s.name);
                        const all = [...enrolled, ...pendingSubjects];
                        const seen = new Set<string>();
                        const unique = all.filter(s => {
                          if (seen.has(s.id)) return false;
                          seen.add(s.id);
                          return true;
                        });
                        if (unique.length === 0) return null;
                        return (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs border-amber-300 text-amber-700 dark:text-foreground hover:bg-amber-50 dark:hover:bg-amber-900/30 dark:border-amber-500/30"
                            onClick={() => {
                              setSuspendStudentId(studentResult.student.id);
                              setSuspendStudentName(studentResult.student.name ?? studentResult.student.email ?? '—');
                              setSuspendSubjects(unique);
                            }}
                          >
                            <PauseCircle className="h-3.5 w-3.5 me-1" />
                            {t('agentPortal.suspendActivate')}
                          </Button>
                        );
                      })()}
                      {/* v116: "عرض الأداء" button — opens the full performance
                          view for this student (enrollments, assignments, quizzes,
                          attendance, lesson progress). */}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs border-sky-300 text-sky-700 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
                        onClick={() => {
                          setViewingStudentId(studentResult.student.id);
                          setViewingStudentName(studentResult.student.name ?? studentResult.student.email ?? '—');
                        }}
                      >
                        <Activity className="h-3.5 w-3.5 me-1" />
                        {t('agentPortal.viewPerformance')}
                      </Button>
                    </div>
                  </div>
                </CardContent>
              </Card>

              {/* v132: Subscriptions + Suspensions combined into a single
                  Tabs card (was two separate cards). Each tab shows its
                  own list. The suspensions tab preserves the v131
                  collapsible behavior + per-row reactivate button. */}
              <Card>
                <CardContent className="p-3">
                  <Tabs defaultValue="subscriptions" dir={direction}>
                    <TabsList className="grid w-full grid-cols-2 mb-3">
                      <TabsTrigger value="subscriptions" className="text-xs gap-1">
                        <BookOpen className="h-3.5 w-3.5" />
                        {t('agentPortal.subscriptionsCount', { count: studentResult.subscriptions.length })}
                      </TabsTrigger>
                      <TabsTrigger value="suspensions" className="text-xs gap-1">
                        <Ban className="h-3.5 w-3.5" />
                        {t('agentPortal.suspensionsCount', { count: studentSuspendedSubjects.length })}
                      </TabsTrigger>
                    </TabsList>

                    {/* ─── Subscriptions tab ─── */}
                    <TabsContent value="subscriptions" className="mt-0">
                      {studentResult.subscriptions.length === 0 ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                          <CheckCircle2 className="h-4 w-4 text-muted-foreground/40" />
                          {t('agentPortal.noActiveSubscriptions')}
                        </div>
                      ) : (
                        <div className="divide-y rounded-md border border-border/60">
                          {studentResult.subscriptions.map((sub) => {
                            const isPaused = (sub.subject as Record<string, unknown> | null)?.is_paused === true;
                            const subjName = sub.subject?.name ?? '—';

                            // v132fix: show the ACTUAL subscription plan, not just
                            // free/paid based on subject.price.
                            //
                            // Logic:
                            // 1. If enrollment_method is 'self_paid' AND we have
                            //    plan info (plan_duration_days or period_label) →
                            //    show the plan label (شهري/ترم/سنوي/...).
                            // 2. If enrollment_method is 'self_paid' but NO plan
                            //    info → show "مدفوع" (paid, unknown plan).
                            // 3. If enrollment_method is NOT 'self_paid' (i.e.,
                            //    'self_join'/'teacher_add'/'agent_register') →
                            //    show "مجاني" (free/permanent enrollment).
                            // 4. If enrollment_method is missing, fall back to
                            //    the old subject.price check.
                            const enrollmentMethod = sub.enrollment_method;
                            const isPaidEnrollment = enrollmentMethod === 'self_paid';
                            const isFreeEnrollment = enrollmentMethod &&
                              enrollmentMethod !== 'self_paid';

                            // Derive plan label from period_label or plan_duration_days.
                            // Uses the same mapping as the student dashboard.
                            let planLabel: string | null = null;
                            if (sub.period_label && sub.period_label.trim()) {
                              planLabel = sub.period_label;
                            } else if (sub.plan_duration_days) {
                              const d = sub.plan_duration_days;
                              planLabel = d >= 365 ? t('agentPortal.durYearly') :
                                d >= 120 ? t('agentPortal.durTerm') :
                                d >= 60 ? t('agentPortal.durTwoTerms') :
                                d === 30 ? t('agentPortal.durMonthly') :
                                t('agentPortal.durDays', { count: d });
                            }

                            // Determine the badge to show.
                            let planBadge: React.ReactNode;
                            if (isPaidEnrollment && planLabel) {
                              // Paid with known plan → show plan label.
                              planBadge = (
                                <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 shrink-0 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                                  <BadgeCheck className="h-2.5 w-2.5 me-0.5" />
                                  {planLabel}
                                </Badge>
                              );
                            } else if (isPaidEnrollment) {
                              // Paid but no plan info → show "مدفوع".
                              planBadge = (
                                <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 shrink-0 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                                  <BadgeCheck className="h-2.5 w-2.5 me-0.5" />
                                  {t('agentPortal.paid')}
                                </Badge>
                              );
                            } else if (isFreeEnrollment) {
                              // Free/permanent enrollment → show "مجاني".
                              planBadge = (
                                <Badge variant="outline" className="text-[9px] bg-sky-50 text-sky-700 border-sky-200 shrink-0 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                                  <Gift className="h-2.5 w-2.5 me-0.5" />
                                  {t('agentPortal.free')}
                                </Badge>
                              );
                            } else {
                              // Fallback: no enrollment_method → use subject.price.
                              const subjectPrice = (sub.subject as { price?: number | null } | null)?.price;
                              const isFreeByPrice = subjectPrice === null || subjectPrice === undefined || subjectPrice === 0;
                              planBadge = isFreeByPrice ? (
                                <Badge variant="outline" className="text-[9px] bg-sky-50 text-sky-700 border-sky-200 shrink-0 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                                  <Gift className="h-2.5 w-2.5 me-0.5" />
                                  {t('agentPortal.free')}
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 shrink-0 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                                  <BadgeCheck className="h-2.5 w-2.5 me-0.5" />
                                  {t('agentPortal.paid')}
                                </Badge>
                              );
                            }

                            return (
                              <div key={sub.id} className="flex items-center justify-between gap-2 p-3">
                                <div className="min-w-0 flex-1 flex items-center gap-2 flex-wrap">
                                  <span className="text-sm font-medium truncate">{subjName}</span>
                                  {planBadge}
                                  {isPaused && (
                                    <Badge variant="outline" className="text-[9px] bg-rose-50 text-rose-700 border-rose-200 shrink-0 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                                      <Ban className="h-2.5 w-2.5 me-0.5" />
                                      {t('agentPortal.suspendedBadge')}
                                    </Badge>
                                  )}
                                </div>
                                <Badge variant={sub.status === 'approved' ? 'default' : 'secondary'} className="text-xs shrink-0">
                                  {sub.status === 'approved' ? t('agentPortal.statusActive') : sub.status}
                                </Badge>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </TabsContent>

                    {/* ─── Suspensions tab ─── */}
                    <TabsContent value="suspensions" className="mt-0">
                      {studentSuspendedSubjects.length === 0 ? (
                        <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
                          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                          {t('agentPortal.noSuspendedSubjects')}
                        </div>
                      ) : (
                        <div className="divide-y rounded-md border border-border/60">
                          {studentSuspendedSubjects.map((s) => (
                            <div key={s.id} className="flex items-center justify-between gap-2 p-3">
                              <div className="min-w-0 flex-1">
                                <span className="text-sm font-medium truncate block">{s.subject_name}</span>
                                {s.reason && (
                                  <p className="text-[10px] text-muted-foreground mt-0.5">{t('agentPortal.reasonLine', { reason: s.reason })}</p>
                                )}
                                <p className="text-[10px] text-muted-foreground">
                                  {s.expires_at ? t('agentPortal.expiresAt', { date: new Date(s.expires_at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' }) }) : t('agentPortal.indefinite')}
                                </p>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <Badge variant="outline" className="text-[9px] bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                                  <Ban className="h-2.5 w-2.5 me-0.5" />
                                  {t('agentPortal.suspendedBadge')}
                                </Badge>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="h-7 text-[10px] px-2 border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-500/30 dark:text-foreground dark:hover:bg-emerald-500/15 dark:bg-white/10 dark:border dark:border-border"
                                  disabled={reactivatingSubjectId === s.subject_id}
                                  onClick={() => reactivateSubject(s.subject_id, s.subject_name)}
                                >
                                  {reactivatingSubjectId === s.subject_id
                                    ? <Loader2 className="h-3 w-3 me-1 animate-spin" />
                                    : <Power className="h-3 w-3 me-1" />}
                                  {t('agentPortal.reactivate')}
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </TabsContent>
                  </Tabs>
                </CardContent>
              </Card>

              {/* Pending orders (with activate/cancel) */}
              {studentResult.pending_orders.length > 0 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Clock className="h-4 w-4 text-amber-600 dark:text-foreground" />
                      {t('agentPortal.pendingOrdersCount', { count: studentResult.pending_orders.length })}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="divide-y">
                      {studentResult.pending_orders.map((o) => (
                        <div key={o.id} className="flex items-center justify-between gap-2 p-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium truncate">{o.subject?.name ?? '—'}</p>
                            <div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
                              {renderPriceBlock(o.base_amount, o.fees_total, o.amount, o.currency)}
                              <span>·</span>
                              <span>{formatDate(o.created_at)}</span>
                            </div>
                          </div>
                          <div className="flex flex-col items-end gap-1 shrink-0">
                            {renderPaymentStatus(o, o.checkout_session_id ? sessionFirstRefMap.get(o.checkout_session_id) : undefined)}
                            <div className="flex items-center gap-1">
                              <Button size="sm" variant="outline" className="h-7 text-xs border-emerald-300 text-emerald-700 dark:text-foreground"
                                disabled={actioningOrderId === o.id} onClick={() => activateOrder(o.id)}>
                                {actioningOrderId === o.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <BadgeCheck className="h-3 w-3" />}
                                {t('agentPortal.activate')}
                              </Button>
                              <Button size="sm" variant="outline" className="h-7 text-xs text-rose-600 dark:text-rose-300"
                                disabled={actioningOrderId === o.id} onClick={() => cancelOrder(o.id)}>
                                <XCircle className="h-3 w-3" />
                              </Button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* v132: Active subscriptions card REMOVED — merged into the
                  Tabs card above (subscriptions tab). */}
            </div>
          )}
        </>
      )}

      {/* ════════ Section: PENDING ORDERS (top-level) ════════ */}
      {/* v132: `pending` is kept as a backward-compat alias for `pendingOrders`. */}
      {(activeSection === 'pendingOrders' || activeSection === 'pending') && (
        <>
          <header className="flex items-center justify-between">
            <h1 className="text-xl font-bold">{t('agentPortal.pendingOrdersTitle')}</h1>
            <Button size="sm" variant="ghost" onClick={fetchPendingOrders} disabled={pendingLoading}>
              {pendingLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </Button>
          </header>

          {pendingLoading ? (
            <div className="flex items-center justify-center py-12">
              <MascotLoader kind="book" size={72} />
            </div>
          ) : pendingOrders.length === 0 ? (
            <Card>
              <CardContent className="py-8 text-center">
                <Inbox className="h-10 w-10 text-muted-foreground/40 mx-auto mb-2" />
                <p className="text-sm text-muted-foreground">{t('agentPortal.noPendingOrders')}</p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="p-0">
                <div className="divide-y">
                  {pendingOrders.map((o) => (
                    <div key={o.id} className="flex items-center justify-between gap-2 p-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium truncate">{o.subject?.name ?? '—'}</span>
                          <Badge variant="secondary" className="text-[10px]">{o.student?.name ?? '—'}</Badge>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5 flex-wrap">
                          {renderPriceBlock(o.base_amount, o.fees_total, o.amount, o.currency)}
                          <span>·</span>
                          <span>{formatDate(o.created_at)}</span>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        {renderPaymentStatus(o, o.checkout_session_id ? sessionFirstRefMap.get(o.checkout_session_id) : undefined)}
                        <div className="flex items-center gap-1">
                          <Button size="sm" variant="outline" className="h-7 text-xs border-emerald-300 text-emerald-700 dark:text-foreground"
                            disabled={actioningOrderId === o.id} onClick={() => activateOrder(o.id)}>
                            {actioningOrderId === o.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <BadgeCheck className="h-3 w-3" />}
                            {t('agentPortal.activate')}
                          </Button>
                          <Button size="sm" variant="outline" className="h-7 text-xs text-rose-600 dark:text-rose-300"
                            disabled={actioningOrderId === o.id} onClick={() => cancelOrder(o.id)}>
                            <XCircle className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}

      {/* ════════ v132: Top-level teacher-data sections ════════ */}
      {/* Each former sub-section of "Teacher View" is now its own sidebar
          entry. We render a shared layout (header + TeacherSectionPreview)
          for each. The preview component handles fetching + rendering. */}
      {['dashboard', 'subjects', 'students', 'tracking', 'financialManagement', 'calendar', 'reports'].includes(activeSection) && (
        <TopLevelSection
          sectionId={activeSection}
          self={self}
          teacher={teacher}
          selfError={selfError}
          onRetry={fetchSelf}
          isRTL={isRTL}
        />
      )}

      {/* v115: Agent-side student suspend/activate dialog */}
      <AgentStudentSuspendDialog
        open={suspendStudentId !== null}
        studentId={suspendStudentId}
        studentName={suspendStudentName}
        subjects={suspendSubjects}
        onClose={() => setSuspendStudentId(null)}
        onChanged={() => {
          // v131: refetch both the student search (to refresh badges)
          // AND the active suspensions list (so the collapsible card
          // updates immediately after a suspend/lift action).
          if (searchCode.trim()) searchStudent();
          if (suspendStudentId) fetchStudentSuspensions(suspendStudentId);
        }}
      />
      </>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// TopLevelSection — v132
//   Replaces the old TeacherViewSection. Each former sub-section of
//   "Teacher View" is now its own top-level sidebar entry, so this
//   component just renders a header (with the section's icon + label)
//   + the TeacherSectionPreview that fetches + displays the data.
//
//   If the agent profile hasn't loaded yet (or failed to load), we
//   show a loading spinner / error card with a Retry button.
// ──────────────────────────────────────────────────────────────
function TopLevelSection({
  sectionId,
  self,
  teacher,
  selfError,
  onRetry,
  isRTL: _isRTL,
}: {
  sectionId: string;
  self: AgentSelf | null;
  teacher: TeacherInfo | null;
  selfError: string | null;
  onRetry: () => void;
  isRTL: boolean;
}) {
  const { t } = useTranslations();
  const sectionDef = AGENT_SECTION_DEFS.find(s => s.id === sectionId);

  // Loading state OR error state (before we have a profile).
  if (!self) {
    return (
      <>
        <header className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-slate-500 to-slate-600 flex items-center justify-center shadow-lg shrink-0">
            {sectionDef?.icon ?? <LayoutDashboard className="h-5 w-5 text-white" />}
          </div>
          <div>
            <h1 className="text-xl font-bold">{sectionDef ? t(sectionDef.label) : '—'}</h1>
            <p className="text-sm text-muted-foreground">{t('agentPortal.loading')}</p>
          </div>
        </header>
        {selfError ? (
          <Card>
            <CardContent className="p-6 space-y-3">
              <div className="flex items-start gap-2">
                <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5 dark:text-rose-300" />
                <div className="space-y-1">
                  <p className="font-semibold text-rose-700 dark:text-rose-300">
                    {t('agentPortal.loadAgentFailed')}
                  </p>
                  <p className="text-xs text-muted-foreground">{selfError}</p>
                  <p className="text-xs text-muted-foreground mt-2">
                    {t('agentPortal.loadAgentFailedHint')}
                  </p>
                </div>
              </div>
              <div className="flex justify-end">
                <Button onClick={onRetry} variant="outline" size="sm">
                  <RefreshCw className="h-4 w-4 me-1" />
                  {t('agentPortal.retry')}
                </Button>
              </div>
            </CardContent>
          </Card>
        ) : (
          <div className="flex items-center justify-center py-12">
            <MascotLoader kind="book" size={72} />
          </div>
        )}
      </>
    );
  }

  // Normal render: header + preview.
  return (
    <>
      <header className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-slate-500 to-slate-600 flex items-center justify-center shadow-lg shrink-0">
          {sectionDef?.icon ?? <LayoutDashboard className="h-5 w-5 text-white" />}
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold truncate">{sectionDef ? t(sectionDef.label) : '—'}</h1>
          <p className="text-sm text-muted-foreground truncate">
            {t('agentPortal.teacherLine', { name: teacher?.name ?? '—' })}
          </p>
        </div>
      </header>

      <Card>
        <CardContent className="space-y-2">
          {/* v132fix: key={sectionId} forces React to unmount the old
              TeacherSectionPreview and mount a fresh one when the agent
              switches sections. Without this, the component stays
              mounted across section changes and briefly renders the OLD
              section's data with the NEW section's view (because
              useEffect hasn't reset state yet). If the old data's shape
              doesn't match the new view's expectations, it throws →
              DashboardErrorBoundary catches → shows "جاري محاولة
              إعادة التحميل" for 2 seconds. The key prop eliminates this
              race entirely. */}
          <TeacherSectionPreview key={sectionId} sectionId={sectionId} />
        </CardContent>
      </Card>
    </>
  );
}

// ──────────────────────────────────────────────────────────────
// TeacherSectionPreview — v114 (real data)
//   Renders a READ-ONLY view of the teacher's data for the agent.
//   Fetches data from /api/agent/teacher-view?section=<id>.
//   Switches on the section id to render the appropriate layout.
//
//   Supported sections (with real data):
//     dashboard           — stats grid (subjects, students, pending, paid)
//     subjects            — list of subjects with name, level, students count, price
//     students            — list of students enrolled in the teacher's courses
//     pendingOrders       — list of pending orders (mirrors agent's Pending section)
//     registration        — list of other agents of the same teacher
//     summaries           — list of summaries
//     questionBank        — list of question banks
//     scormLibrary        — list of SCORM packages
//     financialManagement — monthly revenue aggregate per currency
//
//   Other sections (videos, files, todos, calendar, reports, analytics,
//   notifications, chat, tracking) render an informational placeholder
//   because their data shapes are complex and the agent's Teacher
//   View is a secondary feature; the teacher should use their own login
//   for those.
// ──────────────────────────────────────────────────────────────
// v132: reduced to the 9 active sections. Old labels removed.
const SECTION_LABELS: Record<string, string> = {
  search: 'regAgents.section.search.label',
  pendingOrders: 'regAgents.section.pendingOrders.label',
  dashboard: 'regAgents.section.dashboard.label',
  subjects: 'regAgents.section.subjects.label',
  students: 'regAgents.section.students.label',
  tracking: 'regAgents.section.tracking.label',
  financialManagement: 'regAgents.section.financialManagement.label',
  calendar: 'regAgents.section.calendar.label',
  reports: 'regAgents.section.reports.label',
};

function TeacherSectionPreview({ sectionId }: { sectionId: string }) {
  const { t, direction } = useTranslations();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  // v116: pagination — accumulate items across pages so "load more"
  // appends to the visible list instead of replacing it.
  const [items, setItems] = useState<unknown[]>([]);
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const LIMIT = 20;

  // Reset state when sectionId changes.
  useEffect(() => {
    setItems([]);
    setOffset(0);
    setHasMore(false);
    setTotalCount(0);
    setData(null);
    setError(null);
    setLoading(true);

    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/agent/teacher-view?section=${encodeURIComponent(sectionId)}&limit=${LIMIT}&offset=0`,
          { headers: await getCachedAuthHeaders() },
        );
        const json = await res.json();
        if (cancelled) return;
        if (json.success) {
          setData(json);
          setItems(Array.isArray(json.items) ? json.items : []);
          setHasMore(!!json.has_more);
          setTotalCount(Number(json.total_count ?? (Array.isArray(json.items) ? json.items.length : 0)));
          setOffset(LIMIT);
        } else {
          setError(json.error || t('agentPortal.loadDataFailed'));
        }
      } catch {
        if (!cancelled) setError(t('agentPortal.serverUnreachable'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [sectionId]);

  // v116: listen for 'agent-teacher-view-refresh' events dispatched by
  // child views (StudentsView approve/reject, PendingOrdersView activate/
  // cancel, AgentStudentSuspendDialog onChanged). When the event fires,
  // we re-fetch the current section's data so the UI reflects the change
  // immediately (e.g., an approved enrollment disappears from the pending
  // list, an activated order disappears from the pending orders list).
  useEffect(() => {
    const handler = () => {
      // Reset + refetch.
      setItems([]);
      setOffset(0);
      setHasMore(false);
      setTotalCount(0);
      setData(null);
      setError(null);
      setLoading(true);
      let cancelled = false;
      (async () => {
        try {
          const res = await fetch(
            `/api/agent/teacher-view?section=${encodeURIComponent(sectionId)}&limit=${LIMIT}&offset=0`,
            { headers: await getCachedAuthHeaders() },
          );
          const json = await res.json();
          if (cancelled) return;
          if (json.success) {
            setData(json);
            setItems(Array.isArray(json.items) ? json.items : []);
            setHasMore(!!json.has_more);
            setTotalCount(Number(json.total_count ?? (Array.isArray(json.items) ? json.items.length : 0)));
            setOffset(LIMIT);
          } else {
            setError(json.error || t('agentPortal.loadDataFailed'));
          }
        } catch {
          if (!cancelled) setError(t('agentPortal.serverUnreachable'));
        } finally {
          if (!cancelled) setLoading(false);
        }
      })();
    };
    window.addEventListener('agent-teacher-view-refresh', handler);
    return () => window.removeEventListener('agent-teacher-view-refresh', handler);
  }, [sectionId]);

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      const res = await fetch(
        `/api/agent/teacher-view?section=${encodeURIComponent(sectionId)}&limit=${LIMIT}&offset=${offset}`,
        { headers: await getCachedAuthHeaders() },
      );
      const json = await res.json();
      if (json.success) {
        const newItems = Array.isArray(json.items) ? json.items : [];
        setItems(prev => [...prev, ...newItems]);
        setHasMore(!!json.has_more);
        setOffset(prev => prev + LIMIT);
      } else {
        toast.error(json.error || t('agentPortal.loadMoreFailed'));
      }
    } catch {
      toast.error(t('agentPortal.serverUnreachable'));
    } finally {
      setLoadingMore(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-6">
        <Loader2 className="h-5 w-5 animate-spin text-sky-500" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-md border border-rose-200 bg-rose-50 dark:bg-rose-500/15 dark:border-rose-500/30 p-3 text-xs text-rose-700 dark:text-rose-300 flex items-start gap-2">
        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
        <span>{error}</span>
      </div>
    );
  }

  // Merge the accumulated items back into the data object so each
  // per-section view reads them from the same place.
  const mergedData = data ? { ...data, items } : null;

  return (
    <div dir={direction} className="space-y-2">
      {totalCount > 0 && (
        <div className="text-[10px] text-muted-foreground text-end">
          {t('agentPortal.showingOf', { shown: items.length, total: totalCount })}
        </div>
      )}
      {renderSectionContent(sectionId, mergedData, t)}
      {hasMore && (
        <div className="flex justify-center pt-2">
          <Button size="sm" variant="outline" onClick={loadMore} disabled={loadingMore}>
            {loadingMore ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : <ChevronDown className="h-3.5 w-3.5 me-1" />}
            {t('agentPortal.loadMore')}
          </Button>
        </div>
      )}
    </div>
  );
}

function renderSectionContent(sectionId: string, data: Record<string, unknown> | null, t: (key: string, params?: Record<string, string | number | Date>) => string) {
  if (!data) return null;
  const note = data.note as string | undefined;
  if (note) {
    // Server returned a placeholder note for unsupported sections.
    return (
      <div className="rounded-md border border-dashed border-slate-300 dark:border-slate-700 p-3 bg-slate-50/50 dark:bg-slate-900/30 text-xs text-muted-foreground">
        {note}
      </div>
    );
  }

  switch (sectionId) {
    case 'dashboard':
      return <DashboardView data={data} />;
    case 'subjects':
      return <SubjectsView data={data} />;
    case 'students':
      return <StudentsView data={data} />;
    case 'pendingOrders':
      return <PendingOrdersView data={data} />;
    case 'registration':
      return <RegistrationView data={data} />;
    case 'summaries':
    case 'questionBank':
    case 'scormLibrary':
      return <ItemsListView data={data} idField="id" titleField="title" subtitleField="subject.name" emptyMsg="agentPortal.empty.items" />;
    case 'financialManagement':
      return <FinancialView data={data} />;
    case 'calendar':
      // v132 Phase 7: scheduled events (quizzes + assignments + lectures).
      return <CalendarView data={data} />;
    case 'reports':
      // v132 Phase 7: moderation reports.
      return <ReportsView data={data} />;
    case 'videos':
      return <ItemsListView data={data} idField="id" titleField="title" subtitleField="subject.name" emptyMsg="agentPortal.empty.videos" />;
    case 'files':
      return <ItemsListView data={data} idField="id" titleField="name" subtitleField="subject.name" emptyMsg="agentPortal.empty.files" />;
    case 'todos':
      return <TodosView data={data} />;
    case 'notifications':
      return <NotificationsView data={data} />;
    case 'analytics':
      return <AnalyticsView data={data} />;
    case 'tracking':
      // v132 Phase 5: per-student performance tracking (was AnalyticsView).
      return <TrackingView data={data} />;
    default:
      return (
        <div className="rounded-md border border-dashed border-slate-300 dark:border-slate-700 p-3 bg-slate-50/50 dark:bg-slate-900/30 text-xs text-muted-foreground">
          {t('agentPortal.selectedSection')}: <span className="font-medium">{SECTION_LABELS[sectionId] ? t(SECTION_LABELS[sectionId]) : sectionId}</span>
          <br />
          {t('agentPortal.previewUnavailable')}
        </div>
      );
  }
}

// ──────────────────────────────────────────────────────────────
// v116: per-section views for the newly-added handlers
// ──────────────────────────────────────────────────────────────

function TodosView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string; title: string; completed: boolean;
    due_date: string | null; created_at: string;
  }>;
  if (items.length === 0) return <EmptyState label="agentPortal.empty.todos" />;
  return (
    <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
      {items.map((todo) => (
        <div key={todo.id} className="flex items-center justify-between gap-2 p-2.5 text-xs">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={`font-medium truncate ${todo.completed ? 'line-through text-muted-foreground' : ''}`}>
                {todo.title}
              </span>
              {todo.completed && (
                <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                  {t('agentPortal.completedBadge')}
                </Badge>
              )}
            </div>
            {todo.due_date && (
              <div className="text-[10px] text-muted-foreground mt-0.5">
                {t('agentPortal.dueDate', { date: new Date(todo.due_date).toLocaleDateString('ar-EG') })}
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function NotificationsView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string; title: string; body: string | null;
    type: string | null; is_read: boolean; created_at: string;
  }>;
  if (items.length === 0) return <EmptyState label="agentPortal.empty.notifications" />;
  return (
    <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
      {items.map((n) => (
        <div key={n.id} className={`p-2.5 text-xs ${!n.is_read ? 'bg-sky-50/40 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm' : ''}`}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium truncate">{n.title || '—'}</span>
            {!n.is_read && (
              <Badge variant="default" className="text-[9px] bg-sky-100 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">{t('agentPortal.newBadge')}</Badge>
            )}
          </div>
          {n.body && (
            <p className="text-[10px] text-muted-foreground mt-0.5 line-clamp-2">{n.body}</p>
          )}
          <div className="text-[10px] text-muted-foreground mt-0.5">
            {new Date(n.created_at).toLocaleString('ar-EG', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </div>
        </div>
      ))}
    </div>
  );
}

function AnalyticsView({ data }: { data: Record<string, unknown> }) {
  const stats = (data.stats ?? {}) as {
    total_enrollments: number;
    active_subscriptions: number;
    pending_orders: number;
    paid_orders: number;
  };
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      <StatTile label="agentPortal.stat.totalEnrollments" value={stats.total_enrollments ?? 0} color="sky" icon={<Users className="h-3.5 w-3.5" />} />
      <StatTile label="agentPortal.stat.activeSubscriptions" value={stats.active_subscriptions ?? 0} color="teal" icon={<BadgeCheck className="h-3.5 w-3.5" />} />
      <StatTile label="agentPortal.stat.pendingOrders" value={stats.pending_orders ?? 0} color="amber" icon={<Clock className="h-3.5 w-3.5" />} />
      <StatTile label="agentPortal.stat.paidOrders" value={stats.paid_orders ?? 0} color="emerald" icon={<BadgeCheck className="h-3.5 w-3.5" />} />
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// TrackingView — v132 Phase 5
//   Per-student performance metrics. Shows a table of all enrolled
//   students with their attendance rate, quiz avg score, quiz
//   completion, assignment submission rate, lesson progress, and
//   last activity. Helps the agent follow up on struggling students.
//
//   Color coding:
//     - attendance/quiz/assignment/lesson ≥ 75% → green
//     - 50%-74% → amber
//     - < 50% → red
//     - null (no data) → muted
// ──────────────────────────────────────────────────────────────
function TrackingView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string;
    name: string | null;
    email: string;
    student_code: string | null;
    account_status: string | null;
    enrolled_subjects: number;
    attendance_rate: number | null;
    attendance_detail: { present: number; late: number; absent: number; total: number };
    quiz_avg_score: number | null;
    quiz_completion: number | null;
    quiz_detail: { completed: number; total: number };
    assignment_rate: number | null;
    assignment_detail: { submitted: number; total: number };
    lesson_progress: number | null;
    lesson_detail: { completed: number; total: number };
    last_activity: string | null;
  }>;
  const totalCount = (data.total_count as number) ?? 0;

  if (items.length === 0) return <EmptyState label="agentPortal.empty.trackingStudents" />;

  // Helper: color a percentage value.
  const rateColor = (rate: number | null): string => {
    if (rate === null) return 'text-muted-foreground';
    if (rate >= 75) return 'text-emerald-600 dark:text-foreground';
    if (rate >= 50) return 'text-amber-600 dark:text-foreground';
    return 'text-rose-600 dark:text-rose-300';
  };

  const rateBg = (rate: number | null): string => {
    if (rate === null) return 'bg-muted/40';
    if (rate >= 75) return 'bg-emerald-50 dark:bg-emerald-500/15';
    if (rate >= 50) return 'bg-amber-50 dark:bg-amber-500/15';
    return 'bg-rose-50 dark:bg-rose-500/15';
  };

  const formatActivity = (iso: string | null) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' });
    } catch {
      return '—';
    }
  };

  return (
    <div className="space-y-2">
      <div className="text-[10px] text-muted-foreground">
        {t('agentPortal.totalStudents', { count: totalCount })}
      </div>
      <div className="rounded-md border border-border/60 divide-y max-h-[500px] overflow-y-auto">
        {items.map((s) => (
          <div key={s.id} className="p-2.5 text-xs space-y-2">
            {/* Row 1: student identity */}
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-medium truncate">{s.name ?? '—'}</span>
                  {s.student_code && (
                    <span className="font-mono text-[10px] text-muted-foreground">({s.student_code})</span>
                  )}
                  <Badge variant="outline" className="text-[9px]">{t('agentPortal.subjectCount', { count: s.enrolled_subjects })}</Badge>
                </div>
                <div className="text-[10px] text-muted-foreground truncate mt-0.5" dir="ltr">{s.email}</div>
              </div>
              <div className="text-[10px] text-muted-foreground shrink-0 text-end">
                <div>{t('agentPortal.lastActivity')}</div>
                <div className="font-medium">{formatActivity(s.last_activity)}</div>
              </div>
            </div>
            {/* Row 2: 4 metric tiles */}
            <div className="grid grid-cols-4 gap-1.5">
              {/* Attendance */}
              <div className={`rounded px-2 py-1.5 ${rateBg(s.attendance_rate)}`}>
                <div className="text-[9px] text-muted-foreground">{t('agentPortal.attendance')}</div>
                <div className={`font-bold text-sm ${rateColor(s.attendance_rate)}`}>
                  {s.attendance_rate !== null ? `${s.attendance_rate}%` : '—'}
                </div>
                <div className="text-[8px] text-muted-foreground mt-0.5">
                  {s.attendance_detail.total > 0
                    ? t('agentPortal.attendanceDetail', { present: s.attendance_detail.present, late: s.attendance_detail.late, absent: s.attendance_detail.absent })
                    : t('agentPortal.noSessions')}
                </div>
              </div>
              {/* Quiz avg */}
              <div className={`rounded px-2 py-1.5 ${rateBg(s.quiz_avg_score)}`}>
                <div className="text-[9px] text-muted-foreground">{t('agentPortal.quizAvg')}</div>
                <div className={`font-bold text-sm ${rateColor(s.quiz_avg_score)}`}>
                  {s.quiz_avg_score !== null ? `${s.quiz_avg_score}%` : '—'}
                </div>
                <div className="text-[8px] text-muted-foreground mt-0.5">
                  {s.quiz_detail.completed > 0
                    ? t('agentPortal.completedOf', { completed: s.quiz_detail.completed, total: s.quiz_detail.total })
                    : t('agentPortal.notTested')}
                </div>
              </div>
              {/* Assignment submission */}
              <div className={`rounded px-2 py-1.5 ${rateBg(s.assignment_rate)}`}>
                <div className="text-[9px] text-muted-foreground">{t('agentPortal.assignments')}</div>
                <div className={`font-bold text-sm ${rateColor(s.assignment_rate)}`}>
                  {s.assignment_rate !== null ? `${s.assignment_rate}%` : '—'}
                </div>
                <div className="text-[8px] text-muted-foreground mt-0.5">
                  {s.assignment_detail.total > 0
                    ? t('agentPortal.submittedOf', { submitted: s.assignment_detail.submitted, total: s.assignment_detail.total })
                    : t('agentPortal.noAssignments')}
                </div>
              </div>
              {/* Lesson progress */}
              <div className={`rounded px-2 py-1.5 ${rateBg(s.lesson_progress)}`}>
                <div className="text-[9px] text-muted-foreground">{t('agentPortal.lessonProgress')}</div>
                <div className={`font-bold text-sm ${rateColor(s.lesson_progress)}`}>
                  {s.lesson_progress !== null ? `${s.lesson_progress}%` : '—'}
                </div>
                <div className="text-[8px] text-muted-foreground mt-0.5">
                  {s.lesson_detail.total > 0
                    ? t('agentPortal.lessonsOf', { completed: s.lesson_detail.completed, total: s.lesson_detail.total })
                    : t('agentPortal.noLessons')}
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// Per-section views
// ──────────────────────────────────────────────────────────────

function DashboardView({ data }: { data: Record<string, unknown> }) {
  const stats = (data.stats ?? {}) as {
    total_subjects: number;
    total_students: number;
    pending_orders: number;
    active_subscriptions: number;
  };
  // v132: replaced 'طلبات مدفوعة' (paid_orders) with 'اشتراكات نشطة'
  // (active_subscriptions). The value is the count of approved
  // subject_students rows for the teacher's subjects — i.e., the
  // number of currently-active enrollments.
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      <StatTile label="agentPortal.stat.subjects" value={stats.total_subjects ?? 0} color="sky" icon={<BookOpen className="h-3.5 w-3.5" />} />
      <StatTile label="agentPortal.stat.students" value={stats.total_students ?? 0} color="teal" icon={<Users className="h-3.5 w-3.5" />} />
      <StatTile label="agentPortal.stat.pendingOrders" value={stats.pending_orders ?? 0} color="amber" icon={<Clock className="h-3.5 w-3.5" />} />
      <StatTile label="agentPortal.stat.activeSubscriptions" value={stats.active_subscriptions ?? 0} color="emerald" icon={<BadgeCheck className="h-3.5 w-3.5" />} />
    </div>
  );
}

function StatTile({ label, value, color, icon }: {
  label: string; value: number; color: 'sky' | 'teal' | 'amber' | 'emerald';
  icon: React.ReactNode;
}) {
  const colorMap: Record<string, string> = {
    sky: 'border-sky-200 bg-sky-50/60 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
    teal: 'border-teal-200 bg-teal-50/60 text-teal-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
    amber: 'border-amber-200 bg-amber-50/60 text-amber-700 dark:bg-amber-500/15 dark:text-foreground',
    emerald: 'border-emerald-200 bg-emerald-50/60 text-emerald-700 dark:bg-emerald-500/15 dark:text-foreground',
  };
  const { t } = useTranslations();
  return (
    <div className={`rounded-md border px-3 py-2 ${colorMap[color]}`}>
      <div className="flex items-center justify-between">
        <span className="text-[10px] opacity-80">{t(label)}</span>
        <span className="opacity-80">{icon}</span>
      </div>
      <div className="text-xl font-bold mt-1">{value}</div>
    </div>
  );
}

function SubjectsView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string; name: string; level: string | null; sub_level: string | null;
    price: number | null; is_paused: boolean; students_count: number;
    // v132: active subscription plans for this subject.
    plans: Array<{
      id: string; period_type: string; period_label: string;
      duration_days: number; price: number; currency: string;
    }>;
  }>;
  if (items.length === 0) return <EmptyState label="agentPortal.empty.subjects" />;

  // v132: helper to render a human-readable plan label.
  // Uses period_label if set, otherwise derives from period_type.
  const planLabel = (p: { period_type: string; period_label: string; duration_days: number }) => {
    if (p.period_label && p.period_label.trim()) return p.period_label;
    switch (p.period_type) {
      case 'monthly': return t('agentPortal.durMonthly');
      case 'term': return t('agentPortal.durTerm');
      case 'yearly': return t('agentPortal.durYearly');
      case 'custom': return t('agentPortal.durDays', { count: p.duration_days });
      default: return p.period_type;
    }
  };

  return (
    <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
      {items.map((s) => (
        <div key={s.id} className="flex items-start justify-between gap-2 p-2.5 text-xs">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-medium truncate">{s.name}</span>
              {s.is_paused && (
                <Badge variant="outline" className="text-[9px] bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                  <Ban className="h-2.5 w-2.5 me-0.5" />
                  {t('agentPortal.suspendedBadge')}
                </Badge>
              )}
              {s.level && (
                <Badge variant="secondary" className="text-[9px]">{s.level}{s.sub_level ? ` - ${s.sub_level}` : ''}</Badge>
              )}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              {t('agentPortal.studentCount', { count: s.students_count })}
            </div>
            {/* v132: show all active plans instead of a single default price. */}
            {s.plans.length > 0 ? (
              <div className="flex flex-wrap gap-1 mt-1">
                {s.plans.map((p) => (
                  <Badge key={p.id} variant="outline" className="text-[9px] bg-muted/40">
                    {planLabel(p)}: {' '}
                    {p.price > 0
                      ? <span className="font-medium text-emerald-700 dark:text-foreground">{p.price.toFixed(0)} {p.currency}</span>
                      : <span className="text-sky-600 dark:text-foreground">{t('agentPortal.free')}</span>}
                  </Badge>
                ))}
              </div>
            ) : (
              <div className="mt-1">
                <Badge variant="outline" className="text-[9px] bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-foreground dark:border-amber-500/30 dark:bg-white/10 dark:border dark:border-border">
                  {t('agentPortal.noActivePlans')}
                </Badge>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

function StudentsView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string; name: string | null; email: string;
    student_code: string | null; account_status: string | null;
    enrollments: Array<{ subject_id: string; subject_name: string; status: string; is_free: boolean; enrolled_at: string | null }>;
  }>;
  const totalCount = (data.total_count as number) ?? 0;
  const freeCount = (data.free_count as number) ?? 0;
  const paidCount = (data.paid_count as number) ?? 0;
  const pendingCount = (data.pending_count as number) ?? 0;

  const pendingEnrollments = (data.pending_enrollments ?? []) as Array<{
    enrollment_id: string; student_id: string; student_name: string | null;
    student_email: string; student_code: string | null;
    subject_id: string; subject_name: string; enrollment_method: string; enrolled_at: string | null;
  }>;

  const [actioningId, setActioningId] = useState<string | null>(null);
  // v132: replaced suspendTarget (which opened the AgentStudentSuspendDialog)
  // with viewTarget — a read-only info modal showing the student's details
  // + their enrollments. No suspend/activate actions from this view.
  const [viewTarget, setViewTarget] = useState<typeof items[number] | null>(null);
  const [studentSearch, setStudentSearch] = useState('');

  // v130: client-side search filter — filters by name, email, or code
  const filteredItems = useMemo(() => {
    if (!studentSearch.trim()) return items;
    const q = studentSearch.toLowerCase().trim();
    return items.filter(s =>
      (s.name ?? '').toLowerCase().includes(q) ||
      (s.email ?? '').toLowerCase().includes(q) ||
      (s.student_code ?? '').toLowerCase().includes(q)
    );
  }, [items, studentSearch]);

  const handleApprove = async (subjectId: string, studentId: string, enrollmentId: string) => {
    setActioningId(enrollmentId);
    try {
      const res = await fetch('/api/agent/enrollment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ action: 'approve', subjectId, studentId }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(t('agentPortal.approveSuccess', { count: json.affected }));
        // Reload the section data — the parent TeacherSectionPreview will refetch.
        window.dispatchEvent(new CustomEvent('agent-teacher-view-refresh'));
      } else {
        toast.error(json.error || t('agentPortal.approveFailed'));
      }
    } catch {
      toast.error(t('agentPortal.unexpectedError'));
    } finally {
      setActioningId(null);
    }
  };

  const handleReject = async (subjectId: string, studentId: string, enrollmentId: string) => {
    setActioningId(enrollmentId);
    try {
      const res = await fetch('/api/agent/enrollment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ action: 'reject', subjectId, studentId }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(t('agentPortal.rejectSuccess'));
        window.dispatchEvent(new CustomEvent('agent-teacher-view-refresh'));
      } else {
        toast.error(json.error || t('agentPortal.rejectFailed'));
      }
    } catch {
      toast.error(t('agentPortal.unexpectedError'));
    } finally {
      setActioningId(null);
    }
  };

  return (
    <div className="space-y-3">
      {/* ─── Search box (replaces stats card) ─── */}
      <div className="flex items-center gap-2">
        <Input
          placeholder={t('agentPortal.searchStudentsPlaceholder')}
          value={studentSearch}
          onChange={(e) => setStudentSearch(e.target.value)}
          className="text-xs h-8"
          dir="rtl"
        />
      </div>

      {/* ─── Pending enrollment requests (C4) ─── */}
      {pendingEnrollments.length > 0 && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Clock className="h-4 w-4 text-amber-600 dark:text-foreground" />
              {t('agentPortal.pendingEnrollmentsCount', { count: pendingEnrollments.length })}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="divide-y">
              {pendingEnrollments.map((req) => (
                <div key={req.enrollment_id} className="flex items-center justify-between gap-2 p-2.5 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium truncate">{req.student_name ?? '—'}</span>
                      {req.student_code && (
                        <span className="font-mono text-[10px] text-muted-foreground">({req.student_code})</span>
                      )}
                    </div>
                    <div className="text-[10px] text-muted-foreground mt-0.5 truncate">{req.subject_name}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="sm" variant="outline"
                      className="h-7 text-[10px] border-emerald-300 text-emerald-700 dark:text-foreground"
                      disabled={actioningId === req.enrollment_id}
                      onClick={() => handleApprove(req.subject_id, req.student_id, req.enrollment_id)}
                    >
                      {actioningId === req.enrollment_id
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : <BadgeCheck className="h-3 w-3" />}
                      {t('agentPortal.accept')}
                    </Button>
                    <Button
                      size="sm" variant="outline"
                      className="h-7 text-[10px] text-rose-600 dark:text-rose-300"
                      disabled={actioningId === req.enrollment_id}
                      onClick={() => handleReject(req.subject_id, req.student_id, req.enrollment_id)}
                    >
                      {actioningId === req.enrollment_id
                        ? <Loader2 className="h-3 w-3 animate-spin" />
                        : <XCircle className="h-3 w-3" />}
                      {t('agentPortal.reject')}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* ─── Student list with search filter ─── */}
      {items.length === 0 && pendingEnrollments.length === 0 ? (
        <EmptyState label="agentPortal.empty.students" />
      ) : (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Users className="h-4 w-4 text-teal-600 dark:text-foreground" />
              {t('agentPortal.studentListCount', { count: studentSearch ? filteredItems.length : totalCount })}
            </CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            <div className="divide-y max-h-[500px] overflow-y-auto">
              {filteredItems.map((s) => (
                <div key={s.id} className="p-2.5 hover:bg-muted/30 transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-medium truncate">{s.name ?? '—'}</span>
                        {s.student_code && (
                          <span className="font-mono text-[10px] text-muted-foreground">({s.student_code})</span>
                        )}
                      </div>
                      <div className="text-[10px] text-muted-foreground truncate mt-0.5" dir="ltr">{s.email}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Badge
                        variant={s.account_status === 'active' ? 'default' : 'secondary'}
                        className="text-[9px] px-1.5 py-0"
                      >
                        {s.account_status === 'active' ? t('agentPortal.statusActive') : t('agentPortal.statusPendingShort')}
                      </Badge>
                      {/* v132: replaced 'إدارة' (which opened the suspend
                          dialog) with 'عرض' — a read-only info modal.
                          The button is always shown (no longer hidden when
                          the student has no enrollments) because every
                          student has info worth viewing. */}
                      <Button
                        size="sm" variant="outline"
                        className="h-7 text-[10px] px-2.5 border-sky-300 text-sky-700 dark:text-foreground hover:bg-sky-50 dark:hover:bg-sky-900/30 dark:border-border"
                        onClick={() => setViewTarget(s)}
                      >
                        <Eye className="h-3 w-3 me-1" />
                        {t('agentPortal.view')}
                      </Button>
                    </div>
                  </div>
                  {/* v132: removed the enrollments chips row that was here.
                      The student's enrollments are now only visible inside
                      the 'عرض' info modal — keeps the list clean. */}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* v132: Student info modal (read-only) — replaces the old
          AgentStudentSuspendDialog that was opened by 'إدارة'. Shows
          the student's details + their enrollments. No action buttons. */}
      {viewTarget && (
        <StudentInfoModal student={viewTarget} onClose={() => setViewTarget(null)} />
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// StudentInfoModal — v132
//   Read-only modal showing a student's details + their enrollments.
//   Replaces the old AgentStudentSuspendDialog that was opened by the
//   'إدارة' button. No suspend/activate actions — this view is purely
//   informational. To suspend/activate a student, the agent uses the
//   'search' section (which has the full suspend dialog).
// ──────────────────────────────────────────────────────────────
function StudentInfoModal({
  student,
  onClose,
}: {
  student: {
    id: string; name: string | null; email: string;
    student_code: string | null; account_status: string | null;
    enrollments: Array<{ subject_id: string; subject_name: string; status: string; is_free: boolean; enrolled_at: string | null }>;
  };
  onClose: () => void;
}) {
  const { t, direction } = useTranslations();
  const formatDate = (iso: string | null) => {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
  };
  return (
    <Dialog open={true} onOpenChange={(o) => !o && onClose()}>
      <DialogContent showCloseButton={false} className="full-bleed-dialog max-w-md max-h-[90vh] flex flex-col p-0" dir={direction}>
        <DialogHeader className="shrink-0 p-6 pb-3">
          <DialogTitle className="flex items-center gap-2">
            <Eye className="h-5 w-5 text-sky-600 dark:text-foreground" />
            {t('agentPortal.studentInfo')}
          </DialogTitle>
          <DialogDescription>
            {t('agentPortal.studentInfoDesc')}
          </DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 pb-4 space-y-4">
          {/* Student details */}
          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">{t('agentPortal.nameLabel')}</p>
              <p className="font-medium truncate">{student.name ?? '—'}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t('agentPortal.studentCodeLabel')}</p>
              <p className="font-mono text-xs" dir="ltr">{student.student_code ?? '—'}</p>
            </div>
            <div className="col-span-2">
              <p className="text-xs text-muted-foreground">{t('agentPortal.emailLabel')}</p>
              <p className="font-medium truncate text-xs" dir="ltr">{student.email}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t('agentPortal.accountStatus')}</p>
              <Badge variant={student.account_status === 'active' ? 'default' : 'secondary'} className="text-[10px]">
                {student.account_status === 'active' ? t('agentPortal.statusActive') : t('agentPortal.statusPendingActivation')}
              </Badge>
            </div>
          </div>

          {/* Enrollments */}
          <div className="border-t pt-3">
            <p className="text-xs font-medium text-muted-foreground mb-2">
              {t('agentPortal.subscriptionsCount', { count: student.enrollments.length })}
            </p>
            {student.enrollments.length === 0 ? (
              <div className="text-xs text-muted-foreground text-center py-4">
                {t('agentPortal.noSubscriptions')}
              </div>
            ) : (
              <div className="space-y-1.5 max-h-[300px] overflow-y-auto">
                {student.enrollments.map((e, idx) => (
                  <div key={`${e.subject_id}-${idx}`} className="flex items-center justify-between gap-2 rounded-md border border-border/60 px-2.5 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <span className="font-medium truncate block">{e.subject_name}</span>
                      {e.enrolled_at && (
                        <span className="text-[10px] text-muted-foreground">
                          {t('agentPortal.enrolledAt', { date: formatDate(e.enrolled_at) })}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {e.is_free ? (
                        <Badge variant="outline" className="text-[9px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                          <Gift className="h-2.5 w-2.5 me-0.5" />
                          {t('agentPortal.free')}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                          <BadgeCheck className="h-2.5 w-2.5 me-0.5" />
                          {t('agentPortal.paid')}
                        </Badge>
                      )}
                      <Badge
                        variant={e.status === 'approved' ? 'default' : 'secondary'}
                        className="text-[9px]"
                      >
                        {e.status === 'approved' ? t('agentPortal.statusActive') : e.status}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="shrink-0 border-t px-6 py-3 flex justify-end bg-card">
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PendingOrdersView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string; amount: number; currency: string; status: string; created_at: string;
    provider_order_ref: string | null;
    plan_duration_days?: number | null;
    student: { id: string; name: string | null; email: string; student_code: string | null } | null;
    subject: { id: string; name: string; price: number | null } | null;
  }>;
  const [actioningId, setActioningId] = useState<string | null>(null);
  // v116 fix: MUST destructure + render `confirmDialog` — the hook returns
  // a JSX element that renders the AlertDialog. Without rendering it, the
  // `confirm()` promise never resolves (the dialog is never shown) → the
  // activate/cancel actions hang forever → the user thinks the buttons
  // don't work.
  const { confirmDialog: pendingConfirmDialog, confirm } = useConfirmDialog();

  if (items.length === 0) return <>{pendingConfirmDialog}<EmptyState label="agentPortal.empty.pendingOrders" /></>;
  const formatDate = (iso: string) => {
    try { return new Date(iso).toLocaleDateString('ar-EG', { month: 'short', day: 'numeric' }); }
    catch { return '—'; }
  };

  const handleActivate = async (orderId: string) => {
    const ok = await confirm({
      title: t('agentPortal.activateTitle'),
      description: t('agentPortal.activateDesc'),
      confirmLabel: t('agentPortal.activateLabel'), cancelLabel: t('agentPortal.cancelLabel'),
    });
    if (!ok) return;
    setActioningId(orderId);
    try {
      const res = await fetch('/api/agent/subscriptions/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ orderId }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('agentPortal.activateSuccess'));
        window.dispatchEvent(new CustomEvent('agent-teacher-view-refresh'));
      } else {
        toast.error(json.error || t('agentPortal.activateFailed'));
      }
    } catch {
      toast.error(t('agentPortal.genericError'));
    } finally {
      setActioningId(null);
    }
  };

  const handleCancel = async (orderId: string) => {
    const ok = await confirm({
      title: t('agentPortal.cancelOrderTitle'),
      description: t('agentPortal.cancelOrderDesc'),
      confirmLabel: t('agentPortal.cancelOrderLabel'), cancelLabel: t('agentPortal.cancelLabel'), variant: 'destructive',
    });
    if (!ok) return;
    setActioningId(orderId);
    try {
      const res = await fetch(`/api/agent/orders/${orderId}/cancel`, {
        method: 'POST', headers: { ...(await getCachedAuthHeaders()) },
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('agentPortal.cancelSuccess'));
        window.dispatchEvent(new CustomEvent('agent-teacher-view-refresh'));
      } else {
        toast.error(json.error || t('agentPortal.cancelFailed'));
      }
    } catch {
      toast.error(t('agentPortal.genericError'));
    } finally {
      setActioningId(null);
    }
  };

  return (
    <>
    <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
      {items.map((o) => {
        const isFree = !o.amount || o.amount === 0;
        return (
          <div key={o.id} className="p-2.5 text-xs space-y-1">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium truncate">{o.subject?.name ?? '—'}</span>
                  <Badge variant="secondary" className="text-[9px]">{o.student?.name ?? '—'}</Badge>
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">{formatDate(o.created_at)}</div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                {isFree ? (
                  (() => {
                    const dDays = o.plan_duration_days ?? 30;
                    const dLabel = dDays >= 365 ? t('agentPortal.durYearly') :
                      dDays >= 120 ? t('agentPortal.durTerm') :
                      dDays >= 60 ? t('agentPortal.durTwoTerms') :
                      dDays === 30 ? t('agentPortal.durMonthly') :
                      t('agentPortal.durDays', { count: dDays });
                    return (
                      <Badge variant="outline" className="text-[9px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                        <Gift className="h-2.5 w-2.5 me-0.5" />{t('agentPortal.freeWithDuration', { duration: dLabel })}
                      </Badge>
                    );
                  })()
                ) : (
                  <span className="font-medium text-emerald-700 dark:text-foreground">
                    {Number(o.amount).toFixed(2)} {o.currency}
                  </span>
                )}
              </div>
            </div>
            {/* v116 (C2): activate/cancel buttons — same as the search section's
                pending orders card, but inside the Teacher View's pendingOrders
                section. Uses the same /api/agent/subscriptions/activate +
                /api/agent/orders/[id]/cancel endpoints. */}
            <div className="flex items-center gap-1.5 pt-1 border-t border-border/40">
              <Button
                size="sm" variant="outline"
                className="h-7 text-[10px] border-emerald-300 text-emerald-700 dark:text-foreground"
                disabled={actioningId === o.id}
                onClick={() => handleActivate(o.id)}
              >
                {actioningId === o.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <BadgeCheck className="h-3 w-3" />}
                {t('agentPortal.activate')}
              </Button>
              <Button
                size="sm" variant="outline"
                className="h-7 text-[10px] text-rose-600 dark:text-rose-300"
                disabled={actioningId === o.id}
                onClick={() => handleCancel(o.id)}
              >
                {actioningId === o.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <XCircle className="h-3 w-3" />}
                {t('agentPortal.cancelOrderLabel')}
              </Button>
            </div>
          </div>
        );
      })}
    </div>
    {/* v116 fix: render the confirm dialog — without this, the confirm()
        promise never resolves and the actions hang. */}
    {pendingConfirmDialog}
    </>
  );
}

function RegistrationView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string; display_name: string | null; kind: string | null;
    is_active: boolean; created_at: string;
    user: { id: string; email: string; name: string | null } | null;
  }>;
  if (items.length === 0) return <EmptyState label="agentPortal.empty.otherAgents" />;
  return (
    <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
      {items.map((a) => (
        <div key={a.id} className="p-2.5 text-xs flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-medium truncate">{a.display_name ?? a.user?.name ?? '—'}</span>
              {a.is_active ? (
                <Badge variant="default" className="text-[9px]">{t('agentPortal.statusActive')}</Badge>
              ) : (
                <Badge variant="destructive" className="text-[9px]">{t('agentPortal.statusDisabled')}</Badge>
              )}
              {a.kind && (
                <Badge variant="secondary" className="text-[9px]">{a.kind}</Badge>
              )}
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5 truncate" dir="ltr">
              {a.user?.email ?? '—'}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ItemsListView({ data, idField, titleField, subtitleField, emptyMsg }: {
  data: Record<string, unknown>;
  idField: string; titleField: string; subtitleField: string; emptyMsg: string;
}) {
  const items = (data.items ?? []) as Array<Record<string, unknown>>;
  if (items.length === 0) return <EmptyState label={emptyMsg} />;

  // Resolve nested field paths like 'subject.name' from the item.
  const resolve = (obj: Record<string, unknown>, path: string): unknown => {
    return path.split('.').reduce<unknown>((acc, key) => {
      if (acc && typeof acc === 'object') {
        return (acc as Record<string, unknown>)[key];
      }
      return undefined;
    }, obj);
  };

  return (
    <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
      {items.map((item) => {
        const id = String(item[idField] ?? '');
        const title = String(resolve(item, titleField) ?? '—');
        const subtitle = resolve(item, subtitleField);
        const subtitleText: string = subtitle === null || subtitle === undefined
          ? ''
          : typeof subtitle === 'object'
          ? JSON.stringify(subtitle)
          : String(subtitle);
        return (
          <div key={id} className="p-2.5 text-xs flex items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium truncate">{title}</p>
              {subtitleText && (
                <p className="text-[10px] text-muted-foreground truncate mt-0.5">
                  {subtitleText}
                </p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function FinancialView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  // v132 Phase 6: expanded to show BOTH a per-currency summary (lifetime)
  // AND a paginated list of individual transactions. Payout methods are
  // excluded per the user's instruction — those stay with the teacher.
  const summary = (data.summary ?? []) as Array<{
    currency: string; gross: number; teacher: number; platform: number;
    fees: number; count: number;
  }>;
  const items = (data.items ?? []) as Array<{
    id: string;
    created_at: string;
    status: string;
    gross_amount: number;
    teacher_share: number;
    platform_share: number;
    gateway_fee: number;
    net_amount: number;
    currency: string;
    student: { id: string; name: string | null; student_code: string | null };
    subject: { id: string; name: string | null };
    plan: { period_label: string | null; duration_days: number | null } | null;
  }>;
  const totalCount = (data.total_count as number) ?? 0;

  const formatDate = (iso: string) => {
    try { return new Date(iso).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
  };

  const statusColor = (status: string): string => {
    switch (status) {
      case 'paid': case 'settled': return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'pending': return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'refunded': case 'reversed': return 'bg-rose-50 text-rose-700 border-rose-200';
      default: return 'bg-muted/40 text-muted-foreground border-border';
    }
  };
  const statusLabel = (status: string): string => {
    switch (status) {
      case 'paid': return t('agentPortal.finStatus.paid');
      case 'settled': return t('agentPortal.finStatus.settled');
      case 'pending': return t('agentPortal.finStatus.pending');
      case 'failed': return t('agentPortal.finStatus.failed');
      case 'refunded': return t('agentPortal.finStatus.refunded');
      case 'reversed': return t('agentPortal.finStatus.reversed');
      default: return status;
    }
  };

  if (summary.length === 0 && items.length === 0) {
    return <EmptyState label="agentPortal.empty.financial" />;
  }

  return (
    <div className="space-y-3">
      {/* ─── Summary: per-currency lifetime aggregates ─── */}
      {summary.length > 0 && (
        <div>
          <p className="text-[10px] text-muted-foreground mb-1.5">{t('agentPortal.financialSummary')}</p>
          <div className="rounded-md border border-border/60 divide-y">
            {summary.map((row) => (
              <div key={row.currency} className="p-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium">{row.currency}</span>
                  <span className="text-[10px] text-muted-foreground">{t('agentPortal.txCount', { count: row.count })}</span>
                </div>
                <div className="grid grid-cols-4 gap-1 mt-1.5 text-[10px]">
                  <div>
                    <p className="text-muted-foreground">{t('agentPortal.totalLabel')}</p>
                    <p className="font-medium text-sky-700 dark:text-foreground">{row.gross.toFixed(2)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{t('agentPortal.teacherShare')}</p>
                    <p className="font-medium text-emerald-700 dark:text-foreground">{row.teacher.toFixed(2)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{t('agentPortal.platformShare')}</p>
                    <p className="font-medium text-amber-700 dark:text-foreground">{row.platform.toFixed(2)}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">{t('agentPortal.feesLabel')}</p>
                    <p className="font-medium text-muted-foreground">{row.fees.toFixed(2)}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ─── Transactions list ─── */}
      <div>
        <p className="text-[10px] text-muted-foreground mb-1.5">
          {t('agentPortal.transactionsCount', { count: totalCount })}
        </p>
        {items.length === 0 ? (
          <EmptyState label="agentPortal.empty.transactions" />
        ) : (
          <div className="rounded-md border border-border/60 divide-y max-h-[400px] overflow-y-auto">
            {items.map((tx) => (
              <div key={tx.id} className="p-2.5 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium truncate">{tx.student?.name ?? '—'}</span>
                      {tx.student?.student_code && (
                        <span className="font-mono text-[10px] text-muted-foreground">({tx.student.student_code})</span>
                      )}
                    </div>
                    <div className="text-[10px] text-muted-foreground truncate mt-0.5">
                      {tx.subject?.name ?? '—'}
                      {tx.plan?.period_label && <span className="me-1"> · {tx.plan.period_label}</span>}
                    </div>
                  </div>
                  <div className="text-end shrink-0">
                    <div className="font-medium text-emerald-700 dark:text-foreground">
                      {tx.teacher_share.toFixed(2)} {tx.currency}
                    </div>
                    <div className="text-[9px] text-muted-foreground">
                      {t('agentPortal.ofGross', { amount: tx.gross_amount.toFixed(2) })}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/40">
                  <Badge variant="outline" className={`text-[9px] ${statusColor(tx.status)}`}>
                    {statusLabel(tx.status)}
                  </Badge>
                  <span className="text-[9px] text-muted-foreground">{formatDate(tx.created_at)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// CalendarView — v132 Phase 7
//   Shows scheduled academic events (quizzes, assignments, lectures)
//   for the teacher's subjects. Only future events are shown, sorted
//   by date ascending. Each event is grouped by date.
// ──────────────────────────────────────────────────────────────
function CalendarView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string;
    type: 'quiz' | 'assignment' | 'lecture';
    title: string;
    subject_name: string;
    event_date: string;
    extra: Record<string, unknown>;
  }>;
  const totalCount = (data.total_count as number) ?? 0;

  if (items.length === 0) {
    return <EmptyState label="agentPortal.empty.calendar" />;
  }

  // Group events by date (YYYY-MM-DD).
  const eventsByDate = new Map<string, typeof items>();
  for (const e of items) {
    const dateKey = e.event_date.slice(0, 10); // YYYY-MM-DD
    if (!eventsByDate.has(dateKey)) eventsByDate.set(dateKey, []);
    eventsByDate.get(dateKey)!.push(e);
  }

  const typeIcon = (type: string) => {
    switch (type) {
      case 'quiz': return <FileText className="h-3.5 w-3.5 text-amber-600 dark:text-foreground" />;
      case 'assignment': return <ListTodo className="h-3.5 w-3.5 text-sky-600 dark:text-foreground" />;
      case 'lecture': return <Video className="h-3.5 w-3.5 text-emerald-600 dark:text-foreground" />;
      default: return <Clock className="h-3.5 w-3.5 text-muted-foreground" />;
    }
  };
  const typeLabel = (type: string) => {
    switch (type) {
      case 'quiz': return t('agentPortal.eventQuiz');
      case 'assignment': return t('agentPortal.eventAssignment');
      case 'lecture': return t('agentPortal.eventLecture');
      default: return type;
    }
  };
  const typeColor = (type: string) => {
    switch (type) {
      case 'quiz': return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'assignment': return 'bg-sky-50 text-sky-700 border-sky-200';
      case 'lecture': return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      default: return 'bg-muted/40 text-muted-foreground border-border';
    }
  };

  const formatDate = (iso: string) => {
    try {
      return new Date(iso).toLocaleDateString('ar-EG', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      });
    } catch { return '—'; }
  };
  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch { return ''; }
  };

  return (
    <div className="space-y-2">
      <div className="text-[10px] text-muted-foreground">
        {t('agentPortal.upcomingEvents', { count: totalCount })}
      </div>
      <div className="space-y-2 max-h-[500px] overflow-y-auto">
        {Array.from(eventsByDate.entries()).map(([dateKey, dayEvents]) => (
          <div key={dateKey}>
            <div className="text-xs font-medium text-muted-foreground py-1 px-2 sticky top-0 bg-card/80 backdrop-blur-sm">
              {formatDate(dateKey)}
            </div>
            <div className="space-y-1">
              {dayEvents.map(e => (
                <div key={e.id} className="flex items-start gap-2 rounded-md border border-border/60 p-2 text-xs">
                  <div className="shrink-0 mt-0.5">{typeIcon(e.type)}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-medium truncate">{e.title}</span>
                      <Badge variant="outline" className={`text-[9px] ${typeColor(e.type)}`}>
                        {typeLabel(e.type)}
                      </Badge>
                    </div>
                    <div className="text-[10px] text-muted-foreground mt-0.5">
                      {e.subject_name}
                      {e.event_date && <span className="ms-1">· {formatTime(e.event_date)}</span>}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// ReportsView — v132 Phase 7
//   Shows moderation reports filed by students enrolled in the
//   teacher's subjects. The agent can follow up on student-reported
//   issues. Read-only — the agent can't resolve/dismiss reports
//   (that's an admin/teacher action).
// ──────────────────────────────────────────────────────────────
function ReportsView({ data }: { data: Record<string, unknown> }) {
  const { t } = useTranslations();
  const items = (data.items ?? []) as Array<{
    id: string;
    report_number: string | null;
    target_type: string;
    reason: string;
    description: string | null;
    status: string;
    created_at: string;
    reporter_count: number;
    reporter: { name: string | null; student_code: string | null } | null;
  }>;
  const totalCount = (data.total_count as number) ?? 0;

  if (items.length === 0) {
    return <EmptyState label="agentPortal.empty.reports" />;
  }

  const statusColor = (status: string): string => {
    switch (status) {
      case 'pending': return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'in_progress': return 'bg-sky-50 text-sky-700 border-sky-200';
      case 'resolved': return 'bg-emerald-50 text-emerald-700 border-emerald-200';
      case 'dismissed': return 'bg-muted/40 text-muted-foreground border-border';
      default: return 'bg-muted/40 text-muted-foreground border-border';
    }
  };
  const statusLabel = (status: string): string => {
    switch (status) {
      case 'pending': return t('agentPortal.reportStatus.pending');
      case 'in_progress': return t('agentPortal.reportStatus.inProgress');
      case 'resolved': return t('agentPortal.reportStatus.resolved');
      case 'dismissed': return t('agentPortal.reportStatus.dismissed');
      default: return status;
    }
  };
  const targetTypeLabel = (type: string): string => {
    switch (type) {
      case 'comment': return t('agentPortal.targetType.comment');
      case 'message': return t('agentPortal.targetType.message');
      case 'user': return t('agentPortal.targetType.user');
      case 'other': return t('agentPortal.targetType.other');
      default: return type;
    }
  };

  const formatDate = (iso: string) => {
    try { return new Date(iso).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
  };

  return (
    <div className="space-y-2">
      <div className="text-[10px] text-muted-foreground">
        {t('agentPortal.totalReports', { count: totalCount })}
      </div>
      <div className="rounded-md border border-border/60 divide-y max-h-[500px] overflow-y-auto">
        {items.map(r => (
          <div key={r.id} className="p-2.5 text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-medium truncate">{r.reason}</span>
                  {r.report_number && (
                    <span className="font-mono text-[10px] text-muted-foreground">{r.report_number}</span>
                  )}
                </div>
                <div className="text-[10px] text-muted-foreground mt-0.5">
                  {r.reporter?.name ?? '—'}
                  {r.reporter?.student_code && <span className="ms-1">({r.reporter.student_code})</span>}
                  {' · '}
                  {targetTypeLabel(r.target_type)}
                  {r.reporter_count > 1 && <span className="ms-1">· {t('agentPortal.reportersCount', { count: r.reporter_count })}</span>}
                </div>
              </div>
              <Badge variant="outline" className={`text-[9px] shrink-0 ${statusColor(r.status)}`}>
                {statusLabel(r.status)}
              </Badge>
            </div>
            {r.description && (
              <p className="text-[10px] text-muted-foreground line-clamp-2 pt-1 border-t border-border/40">
                {r.description}
              </p>
            )}
            <div className="text-[9px] text-muted-foreground text-end">
              {formatDate(r.created_at)}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function EmptyState({ label }: { label: string }) {
  const { t } = useTranslations();
  return (
    <div className="rounded-md border border-dashed border-border/60 p-6 text-center text-xs text-muted-foreground">
      {t(label)}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// StudentPerformanceView — v116
//   Full performance view for a single student. Shown when the
//   agent clicks "عرض الأداء" on a searched student.
//   Fetches: enrollments, assignments (submitted + not), quizzes
//   (completed + not), attendance, lesson progress.
// ──────────────────────────────────────────────────────────────
function StudentPerformanceView({ studentId, studentName, onBack }: {
  studentId: string;
  studentName: string;
  onBack: () => void;
}) {
  const { t, direction, isRTL } = useTranslations();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setData(null);
    (async () => {
      try {
        const res = await fetch(`/api/agent/student-performance/${studentId}`, {
          headers: await getCachedAuthHeaders(),
        });
        const json = await res.json();
        if (cancelled) return;
        if (json.success) {
          setData(json);
        } else {
          setError(json.error || t('agentPortal.loadDataFailed'));
        }
      } catch {
        if (!cancelled) setError(t('agentPortal.serverUnreachable'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [studentId]);

  const formatDate = (iso: string | null | undefined) => {
    if (!iso) return '—';
    try { return new Date(iso).toLocaleDateString('ar-EG', { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch { return '—'; }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <MascotLoader kind="book" size={72} />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="p-6 space-y-3">
          <div className="flex items-start gap-2">
            <AlertCircle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5 dark:text-rose-300" />
            <div>
              <p className="font-semibold text-rose-700 dark:text-rose-300">{t('agentPortal.loadPerformanceFailed')}</p>
              <p className="text-xs text-muted-foreground mt-1">{error}</p>
            </div>
          </div>
          <Button onClick={onBack} variant="outline" size="sm">
            <ChevronRight className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
            {t('agentPortal.back')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!data) return null;

  const student = data.student as { name: string | null; email: string; student_code: string | null; account_status: string | null };
  const enrollments = (data.enrollments ?? []) as Array<{
    subject_name: string; status: string; enrollment_method: string;
    current_period_start: string | null; current_period_end: string | null; monthly_price: number | null;
  }>;
  const assignmentsSubmitted = ((data.assignments as Record<string, unknown>)?.submitted ?? []) as Array<Record<string, unknown>>;
  const assignmentsNotSubmitted = ((data.assignments as Record<string, unknown>)?.not_submitted ?? []) as Array<Record<string, unknown>>;
  const quizzesCompleted = ((data.quizzes as Record<string, unknown>)?.completed ?? []) as Array<Record<string, unknown>>;
  const quizzesNotCompleted = ((data.quizzes as Record<string, unknown>)?.not_completed ?? []) as Array<Record<string, unknown>>;
  const attendance = (data.attendance ?? []) as Array<Record<string, unknown>>;
  const lessonProgress = (data.lesson_progress ?? []) as Array<Record<string, unknown>>;

  return (
    <div className="space-y-3" dir={direction}>
      {/* Header with back button */}
      <header className="flex items-center gap-3">
        <button
          onClick={onBack}
          className="shrink-0 flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-1.5 text-xs hover:bg-muted transition-colors"
          title={t('agentPortal.back')}
        >
          <ChevronRight className={`h-4 w-4 ${isRTL ? 'rotate-180' : ''}`} />
        </button>
        <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-sky-500 to-teal-500 flex items-center justify-center shadow-lg shrink-0 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
          <Activity className="h-5 w-5 text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold truncate">{studentName}</h1>
          <p className="text-sm text-muted-foreground truncate">{t('agentPortal.performanceSubtitle')}</p>
        </div>
        <Badge variant={student.account_status === 'active' ? 'default' : 'secondary'} className="text-xs shrink-0">
          {student.account_status === 'active' ? t('agentPortal.statusActive') : t('agentPortal.statusPendingActivation')}
        </Badge>
      </header>

      {/* v130: Tabs layout for student performance sections */}
      <Tabs defaultValue="enrollments" dir={direction}>
        <TabsList className="w-full flex-wrap h-auto gap-1">
          <TabsTrigger value="enrollments" className="text-xs gap-1">
            <BookOpen className="h-3 w-3" />
            {t('agentPortal.tabSubscriptions')}
          </TabsTrigger>
          <TabsTrigger value="assignments" className="text-xs gap-1">
            <FileText className="h-3 w-3" />
            {t('agentPortal.tabAssignments')}
          </TabsTrigger>
          <TabsTrigger value="quizzes" className="text-xs gap-1">
            <Database className="h-3 w-3" />
            {t('agentPortal.tabQuizzes')}
          </TabsTrigger>
          <TabsTrigger value="attendance" className="text-xs gap-1">
            <CalendarIcon className="h-3 w-3" />
            {t('agentPortal.tabAttendance')}
          </TabsTrigger>
          <TabsTrigger value="progress" className="text-xs gap-1">
            <TrendingUp className="h-3 w-3" />
            {t('agentPortal.tabLessonProgress')}
          </TabsTrigger>
        </TabsList>

        {/* Enrollments Tab */}
        <TabsContent value="enrollments">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-sky-600 dark:text-foreground" />
                {t('agentPortal.subscriptionsCount', { count: enrollments.length })}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {enrollments.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">{t('agentPortal.noSubscriptions')}</div>
              ) : (
                <div className="divide-y">
                  {enrollments.map((e, i) => {
                    // v130: show paused + free/paid badges
                    const isPaused = (e as Record<string, unknown>).is_paused === true;
                    const isFree = (e as Record<string, unknown>).is_free === true;
                    return (
                      <div key={i} className="flex items-center justify-between gap-2 p-2.5 text-xs">
                        <div className="min-w-0 flex-1">
                          <p className="font-medium truncate">{e.subject_name}</p>
                          <p className="text-[10px] text-muted-foreground mt-0.5">
                            {e.current_period_end ? t('agentPortal.expiresAt', { date: formatDate(e.current_period_end) }) : t('agentPortal.permanent')}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isPaused && (
                            <Badge variant="outline" className="text-[9px] bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                              <Ban className="h-2.5 w-2.5 me-0.5" />
                              {t('agentPortal.suspendedBadge')}
                            </Badge>
                          )}
                          {isFree ? (
                            <Badge variant="outline" className="text-[9px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                              {t('agentPortal.free')}
                            </Badge>
                          ) : (
                            <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                              {t('agentPortal.paid')}
                            </Badge>
                          )}
                          <Badge variant={e.status === 'approved' && !isPaused ? 'default' : 'secondary'} className="text-[9px]">
                            {e.status === 'approved' ? t('agentPortal.statusActive') : e.status}
                          </Badge>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Assignments Tab */}
        <TabsContent value="assignments">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <FileText className="h-4 w-4 text-amber-600 dark:text-foreground" />
                {t('agentPortal.assignmentsHeader', { submitted: assignmentsSubmitted.length, notSubmitted: assignmentsNotSubmitted.length })}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {assignmentsSubmitted.length === 0 && assignmentsNotSubmitted.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">{t('agentPortal.noAssignmentsEmpty')}</div>
              ) : (
                <div className="divide-y max-h-[400px] overflow-y-auto">
                  {assignmentsSubmitted.map((a, i) => (
                    <div key={`s${i}`} className="flex items-center justify-between gap-2 p-2.5 text-xs bg-emerald-50/30 dark:bg-emerald-500/15 dark:bg-white/10 dark:border dark:border-border">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{String(a.title ?? "—")}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">{String(a.subject_name ?? "—")}</p>
                      </div>
                      <div className="shrink-0 text-end">
                        <span className="font-mono text-emerald-700 dark:text-foreground">
                          {Number(a.score ?? 0).toFixed(0)}/{Number(a.max_score ?? 0)}
                        </span>
                        <Badge variant="outline" className="text-[9px] ms-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-foreground dark:border-emerald-500/30 dark:bg-white/10 dark:border dark:border-border">
                          {t('agentPortal.submittedBadge')}
                        </Badge>
                      </div>
                    </div>
                  ))}
                  {assignmentsNotSubmitted.map((a, i) => (
                    <div key={`n${i}`} className="flex items-center justify-between gap-2 p-2.5 text-xs bg-rose-50/30 dark:bg-rose-500/15">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{String(a.title ?? "—")}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">
                          {String(a.subject_name ?? "—")}
                          {a.due_date ? t('agentPortal.dueSuffix', { date: formatDate(a.due_date as string) }) : ''}
                        </p>
                      </div>
                      <Badge variant="outline" className="text-[9px] shrink-0 bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                        {t('agentPortal.notSubmittedBadge')}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Quizzes Tab */}
        <TabsContent value="quizzes">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <Database className="h-4 w-4 text-purple-600 dark:text-foreground" />
                {t('agentPortal.quizzesHeader', { completed: quizzesCompleted.length, notCompleted: quizzesNotCompleted.length })}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {quizzesCompleted.length === 0 && quizzesNotCompleted.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">{t('agentPortal.noQuizzes')}</div>
              ) : (
                <div className="divide-y max-h-[400px] overflow-y-auto">
                  {quizzesCompleted.map((q, i) => (
                    <div key={`q${i}`} className="flex items-center justify-between gap-2 p-2.5 text-xs bg-emerald-50/30 dark:bg-emerald-500/15 dark:bg-white/10 dark:border dark:border-border">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{String(q.title ?? "—")}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">{String(q.subject_name ?? "—")}</p>
                      </div>
                      <div className="shrink-0 text-end">
                        <span className="font-mono text-emerald-700 dark:text-foreground">
                          {Number(q.score ?? 0).toFixed(0)}/{Number(q.max_score ?? 0)}
                        </span>
                      </div>
                    </div>
                  ))}
                  {quizzesNotCompleted.map((q, i) => (
                    <div key={`qn${i}`} className="flex items-center justify-between gap-2 p-2.5 text-xs bg-rose-50/30 dark:bg-rose-500/15">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{String(q.title ?? "—")}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">{String(q.subject_name ?? "—")}</p>
                      </div>
                      <Badge variant="outline" className="text-[9px] shrink-0 bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30">
                        {t('agentPortal.notTaken')}
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Attendance Tab */}
        <TabsContent value="attendance">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <CalendarIcon className="h-4 w-4 text-teal-600 dark:text-foreground" />
                {t('agentPortal.attendanceHeader', { count: attendance.length })}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {attendance.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">{t('agentPortal.noAttendanceData')}</div>
              ) : (
                <div className="divide-y">
                  {attendance.map((a, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 p-2.5 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{String(a.subject_name ?? "—")}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">
                          {t('agentPortal.attendanceLine', { present: Number(a.present ?? 0), late: Number(a.late ?? 0), absent: Number(a.absent ?? 0) })}
                        </p>
                      </div>
                      <Badge
                        variant={Number(a.percentage ?? 0) >= 75 ? 'default' : 'destructive'}
                        className="text-[9px] shrink-0"
                      >
                        {Number(a.percentage ?? 0)}%
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Lesson Progress Tab */}
        <TabsContent value="progress">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-indigo-600 dark:text-foreground" />
                {t('agentPortal.progressHeader', { count: lessonProgress.length })}
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {lessonProgress.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">{t('agentPortal.noProgressData')}</div>
              ) : (
                <div className="divide-y">
                  {lessonProgress.map((lp, i) => (
                    <div key={i} className="flex items-center justify-between gap-2 p-2.5 text-xs">
                      <div className="min-w-0 flex-1">
                        <p className="font-medium truncate">{String(lp.subject_name ?? "—")}</p>
                        <p className="text-[10px] text-muted-foreground mt-0.5">
                          {t('agentPortal.completedOfLessons', { completed: Number(lp.completed_lessons ?? 0), total: Number(lp.total_lessons ?? 0) })}
                        </p>
                      </div>
                      <Badge variant="outline" className="text-[9px] shrink-0">
                        {Number(lp.percentage ?? 0)}%
                      </Badge>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
