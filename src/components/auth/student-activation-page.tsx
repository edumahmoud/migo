'use client';

import { useCallback, useEffect, useState, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Loader2, KeyRound, Copy, Link as LinkIcon, BookOpen, CreditCard,
  CheckCircle2, AlertCircle, RefreshCw, LogOut, Check, X,
  Clock, Gift, Search, ChevronDown,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { toast } from 'sonner';
import { useAuthStore } from '@/stores/auth-store';
import { useAppStore } from '@/stores/app-store';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { fetchWithTimeout, isRetryableStatus, RETRY_DELAYS_MS } from '@/lib/fetch-with-timeout';
import { useTranslations } from '@/i18n/use-translations';
import { supabase } from '@/lib/supabase';
import {
  PaymentSummaryDialog,
  type PaymentSummaryOrder,
} from '@/components/student/payment-summary-dialog';
import {
  createCheckoutSession,
  PaymentActionError,
  getPaymentActionErrorMessage,
  type CheckoutSessionItem,
} from '@/lib/student/payment-action';

interface AvailableCourse {
  id: string; name: string; description: string | null;
  level: string | null; sub_level: string | null;
  price: number; currency: string; teacher_name: string | null;
}
interface OrderRow {
  id: string; subject_id: string; amount: number; currency: string;
  provider: string; status: string;
  created_at: string; paid_at: string | null;
  checkout_session_id?: string | null;
  provider_order_ref?: string | null;
}
interface Subscription {
  subject_id: string; status: string; enrollment_method: string;
  current_period_start: string | null; current_period_end: string | null;
  next_billing_at: string | null; monthly_price: number | null; enrolled_at: string;
}
interface ActivationData {
  student: { id: string; email: string; name: string | null; student_code: string | null; account_status: string };
  linked_teachers: Array<{ teacher: { id: string; name: string | null; email: string; teacher_code: string } | null; status: string }>;
  available_courses: AvailableCourse[];
  recent_orders: OrderRow[];
  subscriptions: Subscription[];
}


/**
 * One price string for the selector and the badge.
 *
 * The badge used to print `${price} ${currency}/${period}`, which in an RTL line renders as
 * "EGP/3 1000.00 أشهر" — the parts jammed in an order nobody reads. Both places now build the
 * string here, so they cannot drift apart again: amount, currency, then the period.
 */
function planPriceText(price: number, currency: string, periodLabel: string): string {
  const amount = Number.isFinite(price) ? price.toFixed(2) : '0.00';
  return `${amount} ${currency} — ${periodLabel}`;
}

export default function StudentActivationPage() {
  const { t, direction, locale } = useTranslations();
  const router = useRouter();
  const { signOut, user } = useAuthStore();
  const { reset: resetAppStore } = useAppStore();

  const [data, setData] = useState<ActivationData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [silentRefreshing, setSilentRefreshing] = useState(false);
  const [teacherCode, setTeacherCode] = useState('');
  // Pre-activation search: by teacher code (as before) or by course code, which also
  // creates the approved teacher link so a purchase needs no link request.
  const [searchMode, setSearchMode] = useState<'teacher' | 'course'>('teacher');
  const [searchingCourse, setSearchingCourse] = useState(false);
  const [courseTeacherCode, setCourseTeacherCode] = useState('');
  // The course found by a course-code search. It is shown on its own card, and
  // the courses card stays hidden until a search actually returns something.
  const [courseResult, setCourseResult] = useState<AvailableCourse | null>(null);
  const [searchingTeacher, setSearchingTeacher] = useState(false);
  // The teacher found by a teacher-code search, with their open courses.
  // Searching writes nothing: no link row, no order.
  const [teacherResult, setTeacherResult] = useState<{ teacher: { id: string; name: string | null; teacher_code: string | null; avatar_url: string | null }; courses: AvailableCourse[] } | null>(null);
  // Teacher-code search shows the teacher first; their courses open only when
  // the student asks for them.
  const [showTeacherCourses, setShowTeacherCourses] = useState(false);
  // Pending-orders card: one pending item opens by default, two or more start
  // collapsed with a count badge. null means "use the default".
  const [pendingOpenManual, setPendingOpenManual] = useState<boolean | null>(null);
  const reduceMotion = useReducedMotion();
  const [selectedCourses, setSelectedCourses] = useState<Set<string>>(new Set());
  // v116: per-course selected plan + plans map (mirrors the subjects-section
  // logic so the activation page can show the same plan selector + send
  // planId when subscribing).
  const [selectedPlanIds, setSelectedPlanIds] = useState<Record<string, string>>({});
  const [subjectPlans, setSubjectPlans] = useState<Record<string, Array<{ id: string; period_type: string; period_label: string; duration_days: number; price: number; currency: string; is_default?: boolean }>>>({});
  const [submitting, setSubmitting] = useState(false);
  // ─── Payment Summary dialog state ───
  // For "continue payment on existing pending order" flow.
  // When a student clicks "Complete Payment" on a pending order in
  // the "قيد الدفع" list, we open the SAME Payment Summary dialog used
  // by the new-order flow — no new order is created, the existing
  // order's ID is passed to /api/student/orders/[id]/pay.
  //
  // Phase 14.1 (multi-subject): also supports a CONSOLIDATED view of
  // multiple pending orders grouped into one checkout session. The
  // student can click "Complete Payment for All" to pay them all in
  // one Paymob Intention.
  const [paymentSummaryOrder, setPaymentSummaryOrder] = useState<PaymentSummaryOrder | null>(null);
  const [paymentSummaryOpen, setPaymentSummaryOpen] = useState(false);
  const [sessionItems, setSessionItems] = useState<CheckoutSessionItem[] | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);

  const studentId = user?.id;

  // Silent reload — updates data WITHOUT showing the full-page loading spinner.
  // Used by realtime events and action callbacks (link teacher, create order).
  const silentReload = useCallback(async () => {
    setSilentRefreshing(true);
    try {
      const res = await fetchWithTimeout('/api/student/activation/me', { headers: await getCachedAuthHeaders() }, 12_000);
      const json = await res.json();
      if (json.success) {
        setData(json as ActivationData);
        if ((json as ActivationData).student.account_status === 'active') {
          toast.success(t('activation.accountActivatedOpening'));
          setTimeout(() => router.push('/'), 1500);
        }
      }
    } catch {
      // Silent — don't show error toast on background refreshes
    } finally {
      setSilentRefreshing(false);
    }
  }, [router]);

  // Subscription plans for the available courses — loaded in the background so a
  // slow plans endpoint can never hold the whole page on its spinner.
  const loadPlans = useCallback(async (payload: ActivationData) => {
    const courseIds = (payload.available_courses ?? []).map((c) => c.id);
    if (courseIds.length === 0) return;
    const plansMap: Record<string, Array<{ id: string; period_type: string; period_label: string; duration_days: number; price: number; currency: string; is_default?: boolean }>> = {};
    await Promise.all(courseIds.map(async (sid: string) => {
      try {
        const pres = await fetchWithTimeout(`/api/subjects/${sid}/subscription-plans`, {}, 8000);
        const pjson = await pres.json();
        if (pjson.success && pjson.data?.length > 0) {
          plansMap[sid] = pjson.data;
        } else {
          // No stored plans → synthesize a fallback monthly plan.
          const courseInfo = (payload.available_courses ?? []).find((c) => c.id === sid);
          if (courseInfo) {
            plansMap[sid] = [{
              id: `default-monthly-${sid}`,
              period_type: 'monthly',
              period_label: '',
              duration_days: 30,
              price: Number(courseInfo.price) || 0,
              currency: courseInfo.currency || 'EGP',
            }];
          }
        }
      } catch { /* ignore — no plans for this subject */ }
    }));
    // Merge, so a course found by its own code keeps its plans.
    setSubjectPlans(prev => ({ ...prev, ...plansMap }));
  }, []);

  // Initial load — shows the full-page spinner (only on first mount).
  // Two things keep this from spinning forever (the bug students hit on the APK
  // right after signup): the request is retried with backoff because the user row
  // and the session are still settling for a few seconds (the API answers 401/403
  // in the meantime), and every attempt has a hard timeout. If all attempts fail
  // the page shows the reason plus retry/reload instead of an endless spinner.
  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    let lastError = t('common.unexpectedError');
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        const res = await fetchWithTimeout('/api/student/activation/me', { headers: await getCachedAuthHeaders() });
        const json = await res.json().catch(() => null);
        if (res.ok && json?.success) {
          const payload = json as ActivationData;
          setData(payload);
          setLoading(false);
          void loadPlans(payload);
          if (payload.student.account_status === 'active') {
            toast.success(t('activation.accountActivatedOpening'));
            setTimeout(() => router.push('/'), 1500);
          }
          return;
        }
        lastError = json?.error || t('common.unexpectedError');
        if (!isRetryableStatus(res.status)) break;
      } catch {
        lastError = t('common.unexpectedError');
      }
      if (attempt < RETRY_DELAYS_MS.length) {
        await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
      }
    }
    setLoadError(lastError);
    setLoading(false);
  }, [t, router, loadPlans]);

  // Initial load only — no polling.
  useEffect(() => { load(); }, [load]);

  // v110: Auto-call verify-after-redirect when the page loads and there are
  // pending orders with a provider_order_ref (payment was initiated on Paymob).
  // This triggers the time-based fallback (Strategy 2) which activates orders
  // that are > 2 minutes old — even if the student didn't return via
  // ?payment_callback=success redirect.
  useEffect(() => {
    if (!studentId || loading) return;
    // Check if there are any pending orders with a provider_order_ref
    const pendingWithRef = data?.recent_orders?.filter(
      (o: any) => o.status === 'pending' && o.provider_order_ref && o.provider_order_ref.length > 5 && !o.provider_order_ref.startsWith('order_') && !o.provider_order_ref.startsWith('free_')
    );
    if (pendingWithRef && pendingWithRef.length > 0) {
      console.info('[activation-page] found pending orders with provider_order_ref — calling verify-after-redirect');
      (async () => {
        try {
          const { getCachedAuthHeaders } = await import('@/lib/client-auth');
          const headers = await getCachedAuthHeaders();
          const res = await fetch('/api/student/orders/verify-after-redirect', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...headers },
            body: JSON.stringify({}),
          });
          const json = await res.json();
          // Only reload when something was actually activated: a successful
          // call that activated nothing must not pull the page out from under
          // the student (the same guard page.tsx uses).
          const activated = Array.isArray(json.activated_orders)
            ? json.activated_orders.length
            : Array.isArray(json.order_ids)
              ? json.order_ids.length
              : 0;
          if (json.success && activated > 0) {
            console.info('[activation-page] verify-after-redirect activated orders:', json.activated_orders || json.order_ids);
            window.location.reload();
          }
        } catch (err) {
          console.error('[activation-page] auto verify-after-redirect failed:', err);
        }
      })();
    }
  }, [studentId, loading, data, load]);

  // ─── Realtime subscriptions (replaces polling) ───
  // Fires ONLY when actual DB changes happen — no interval, no page refresh.
  // Uses silentReload (no full-page spinner) so the update is instant.
  useEffect(() => {
    if (!studentId) return;

    const channel = supabase
      .channel('activation-realtime')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'orders', filter: `student_id=eq.${studentId}` },
        () => { silentReload(); }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'subject_students', filter: `student_id=eq.${studentId}` },
        () => { silentReload(); }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'users', filter: `id=eq.${studentId}` },
        () => { silentReload(); }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [studentId, silentReload]);

  // Teacher-code search. Read-only: it looks the teacher up and lists their open
  // courses. No teacher_student_links row is written here; the 'prospect' row is
  // written at the buy tap and the approved link only after a confirmed payment.
  const handleSearchTeacher = async () => {
    if (!teacherCode.trim()) { toast.error(t('activation.enterTeacherCode')); return; }
    setSearchingTeacher(true);
    setTeacherResult(null);
    try {
      const res = await fetch(
        `/api/student/activation/courses?teacher=${encodeURIComponent(teacherCode.trim())}`,
        { headers: await getCachedAuthHeaders() },
      );
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('activation.teacherCodeNotFound'));
        return;
      }
      const teacher = json.teacher as { id: string; name: string | null; teacher_code: string | null; avatar_url: string | null };
      const courses = (json.courses ?? []) as AvailableCourse[];
      setTeacherResult({ teacher, courses });
      setShowTeacherCourses(false);
      // Kept only so the buy tap can record the lookup row the orders API needs.
      setCourseTeacherCode(teacher?.teacher_code ?? '');
      setSelectedCourses(new Set());
      setSelectedPlanIds({});
      // The searched code stays in the field: the student can see what was
      // looked up and correct one character instead of retyping it.
      // Plans for the found courses (they are not part of available_courses yet).
      const plansMap: Record<string, Array<{ id: string; period_type: string; period_label: string; duration_days: number; price: number; currency: string; is_default?: boolean }>> = {};
      await Promise.all(courses.map(async (c) => {
        try {
          const pres = await fetchWithTimeout(`/api/subjects/${c.id}/subscription-plans`, {}, 8000);
          const pjson = await pres.json();
          plansMap[c.id] = pjson.success && pjson.data?.length > 0
            ? pjson.data
            : [{ id: `default-monthly-${c.id}`, period_type: 'monthly', period_label: '', duration_days: 30, price: Number(c.price) || 0, currency: c.currency || 'EGP' }];
        } catch { /* plans are optional — the API resolves the default plan */ }
      }));
      setSubjectPlans(prev => ({ ...prev, ...plansMap }));
    } catch { toast.error(t('common.unexpectedError')); }
    finally { setSearchingTeacher(false); }
  };

  const handleSearchCourse = async () => {
    if (!teacherCode.trim()) { toast.error(t('activation.enterCourseCode')); return; }
    setSearchingCourse(true);
    try {
      const res = await fetch(
        `/api/student/activation/courses?code=${encodeURIComponent(teacherCode.trim())}`,
        { headers: await getCachedAuthHeaders() },
      );
      const json = await res.json();
      if (!json.success || !json.courses?.length) {
        toast.error(json.error || t('activation.courseCodeNotFound'));
        return;
      }
      const course = json.courses[0] as AvailableCourse;
      // Searching a course code creates nothing: no link, no order. The teacher code is
      // only kept so checkout can record the lookup row the orders API requires. The
      // approved link itself is created by the enrollment trigger after a paid purchase.
      setCourseTeacherCode((json.teacher as { teacher_code?: string | null } | null)?.teacher_code ?? '');
      setCourseResult({ ...course, teacher_name: (json.teacher as { name?: string | null } | null)?.name ?? null });
      setSelectedCourses(new Set([course.id]));
      // Same as the teacher tab: keep the code visible after a search.
      // Plans for the found course (the search result is not part of
      // available_courses, so the usual plan loader never sees it).
      try {
        const pres = await fetchWithTimeout(`/api/subjects/${course.id}/subscription-plans`, {}, 8000);
        const pjson = await pres.json();
        const list = pjson.success && pjson.data?.length > 0
          ? pjson.data
          : [{ id: `default-monthly-${course.id}`, period_type: 'monthly', period_label: '', duration_days: 30, price: Number(course.price) || 0, currency: course.currency || 'EGP' }];
        setSubjectPlans(prev => ({ ...prev, [course.id]: list }));
      } catch { /* plans are optional — the API resolves the default plan */ }
      await silentReload();
    } catch { toast.error(t('common.unexpectedError')); }
    finally { setSearchingCourse(false); }
  };

  const toggleCourse = (id: string) => {
    setSelectedCourses(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const handleSubmitOrders = async () => {
    if (selectedCourses.size === 0) { toast.error(t('activation.selectAtLeastOneCourse')); return; }
    // One tap, one order: the request can take seconds and a second tap used to
    // fire a second order. The button is disabled while submitting, and this
    // guard covers a double tap that lands before React re-renders.
    if (submitting) return;
    setSubmitting(true);
    try {
      // v116 fix: send per-subject planIds so each subject uses its own
      // selected plan (e.g., subject A with free plan, subject B with yearly).
      // Before this fix, only a SINGLE planId was sent (for single-subject
      // subscriptions). Multi-subject subscriptions used subject.price for
      // ALL subjects → free plans were ignored → all orders became paid.
      // Now: build a { subjectId: planId } map from selectedPlanIds,
      // stripping synthetic 'default-monthly-' IDs.
      const selectedSubjectIds = Array.from(selectedCourses);
      const planIds: Record<string, string> = {};
      for (const sid of selectedSubjectIds) {
        const pid = selectedPlanIds[sid];
        if (pid && !pid.startsWith('default-monthly-')) {
          planIds[sid] = pid;
          continue;
        }
        // Nothing picked by hand: send the plan the selector is showing (the teacher's
        // marked plan, else the first active one) instead of letting the API guess a
        // different one than the student is looking at.
        const rows = (subjectPlans[sid] ?? []).filter(p => !p.id.startsWith('default-monthly-'));
        const fallback = rows.find(p => p.is_default === true) ?? rows[0];
        if (fallback) planIds[sid] = fallback.id;
      }
      // A course found by its own code has no teacher row yet, and the orders API
      // requires one. This records the 'prospect' lookup row (grants nothing); the
      // approved link is created by the trigger once the purchase is confirmed.
      if (courseTeacherCode) {
        const linkRes = await fetch('/api/student/activation/link-teacher', {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
          body: JSON.stringify({ teacherCode: courseTeacherCode }),
        });
        const linkJson = await linkRes.json();
        if (!linkJson.success) {
          toast.error(linkJson.error || t('common.unexpectedError'));
          setSubmitting(false);
          return;
        }
        setCourseTeacherCode('');
      }
      const res = await fetch('/api/student/orders', {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({
          subjectIds: selectedSubjectIds,
          ...(Object.keys(planIds).length > 0 ? { planIds } : {}),
        }),
      });
      const json = await res.json();
      if (json.success) {
        setSelectedCourses(new Set());
        setSelectedPlanIds({});
        await silentReload();

        // ─── Phase 14.1: multi-subject checkout ───
        // After creating the pending orders, identify which were paid
        // courses (status='pending'). If there are MULTIPLE paid orders,
        // open a consolidated Payment Summary dialog with all of them.
        // If there's exactly ONE paid order, open the single-order dialog
        // (Phase 14.0 backward compat). If there are ZERO paid orders
        // (all free), just show the success toast.
        const createdOrders: Array<{
          id?: string; subject_id?: string; amount?: number | string;
          currency?: string; status?: string; subject_name?: string;
          free?: boolean; error?: string;
        }> = Array.isArray(json.created_orders) ? json.created_orders : [];

        const paidOrders = createdOrders.filter(
          (o) => o.status === 'pending' && !o.free && Number(o.amount ?? 0) > 0,
        );

        if (paidOrders.length === 0) {
          // No NEW paid orders were created. Check if any were skipped
          // (already had pending orders from a previous attempt):
          const skippedSubjectIds: string[] = Array.isArray(json.skipped) ? json.skipped : [];
          // v118: check if any orders failed to create (not_available)
          const notAvailable: Array<{ subject_id?: string; reason?: string }> = Array.isArray(json.not_available) ? json.not_available : [];
          if (notAvailable.length > 0) {
            // Some orders failed to create — show error
            const reasons = notAvailable.map(n => n.reason).filter(Boolean).join(' • ');
            toast.error(reasons || t('activation.someOrdersFailed'));
          } else if (skippedSubjectIds.length > 0) {
            // Orders already exist for these subjects — show a message
            // telling the user to complete payment from the pending list
            toast.info(t('activation.pendingOrdersExist'));
          } else {
            // All free courses — show the existing success toast
            toast.success(json.message || t('activation.ordersCreated'));
          }
        } else if (paidOrders.length === 1) {
          // Single paid order — open the single-order Payment Summary
          const o = paidOrders[0];
          // v118 FIX: find the subject's original catalog price from
          // available_courses so we have a reliable fallback when
          // base_amount is NULL (which happens when the order was
          // created by a code path that didn't set base_amount, or
          // when the v88 columns don't exist yet).
          // OLD behavior: baseAmount = o.base_amount ?? o.amount
          //   → if base_amount is null, falls back to grand_total
          //   → the dialog shows "course price = grand_total" with
          //     no fees breakdown → confusing
          // NEW behavior: baseAmount = o.base_amount ?? subjectPrice ?? o.amount
          //   → if base_amount is null, uses the subject's catalog price
          //   → the dialog shows the correct base price + fees breakdown
          const subj = data?.available_courses.find(c => c.id === o.subject_id);
          const subjectPrice = subj?.price;
          const baseAmountFallback = (o as { base_amount?: number }).base_amount != null
            ? Number((o as { base_amount?: number }).base_amount)
            : (subjectPrice != null ? Number(subjectPrice) : Number(o.amount ?? 0));
          setPaymentSummaryOrder({
            orderId: String(o.id),
            subjectName: String(o.subject_name ?? '—'),
            amount: Number((o as { grand_total?: number }).grand_total ?? o.amount),
            currency: String(o.currency ?? 'EGP'),
            baseAmount: baseAmountFallback,
            feesTotal: Number((o as { fees_total?: number }).fees_total ?? 0),
            grandTotal: Number((o as { grand_total?: number }).grand_total ?? o.amount),
            feesBreakdown: (o as { fees_breakdown?: Array<{ code: string; name_ar: string; name_en: string; fee_kind: string; value: number; base_amount: number; calculated_amount: number }> }).fees_breakdown ?? [],
          });
          setPaymentSummaryOpen(true);
        } else {
          // Multiple paid orders — create a checkout session, then open
          // the consolidated Payment Summary dialog. All selected paid
          // orders are grouped under ONE checkout_session_id so the
          // student pays for all of them in a single Paymob Intention.
          const orderIds = paidOrders.map((o) => String(o.id));
          try {
            const session = await createCheckoutSession(orderIds, await getCachedAuthHeaders());
            setPaymentSummaryOrder(null); // single-order mode disabled
            setSessionItems(session.items);
            setSessionId(session.session_id);
            setPaymentSummaryOpen(true);
            toast.info(
              t('student.payment.paymentSummaryDesc') +
              ` — ${session.item_count} ${t('student.payment.coursesLabel')} • ${session.total_amount.toFixed(2)} ${session.currency}`,
            );
          } catch (err) {
            // Session creation failed — show categorized error
            const message = err instanceof PaymentActionError
              ? getPaymentActionErrorMessage(err, t('student.payment.paymentInitFailed'))
              : (err instanceof Error ? err.message : t('student.payment.paymentInitFailed'));
            toast.error(message);
            // Fall back to showing the success toast (orders were created,
            // the student can pay them individually from the pending list)
            toast.success(json.message || t('activation.ordersCreated'));
          }
        }
      } else toast.error(json.error || t('common.unexpectedError'));
    } catch { toast.error(t('common.unexpectedError')); }
    finally { setSubmitting(false); }
  };

  const copy = async (text: string, label: string) => {
    try { await navigator.clipboard.writeText(text); toast.success(t('activation.copiedLabel', { label })); }
    catch { toast.error(t('activation.copyFailed')); }
  };

  const handleSignOut = () => { resetAppStore(); try { signOut(); } catch {} router.push('/'); };

  const courseNameById = useMemo(() => {
    const m = new Map<string, string>();
    if (data) {
      data.available_courses.forEach(c => m.set(c.id, c.name));
      // v128: use subject_name directly (from the separate query in the API,
      // not from a JOIN that might fail due to RLS)
      data.recent_orders.forEach((o: any) => {
        if (o.subject_id && o.subject_name && !m.has(o.subject_id)) {
          m.set(o.subject_id, o.subject_name);
        }
      });
    }
    return m;
  }, [data]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-background">
        <div className="flex items-center gap-2 text-sky-700 dark:text-white">
          <Loader2 className="h-5 w-5 animate-spin" /><span>{t('activation.loadingPage')}</span>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-background p-6" dir={direction}>
        <div className="w-full max-w-sm space-y-3 rounded-xl border border-sky-100 bg-white/90 p-6 text-center dark:border-border dark:bg-none dark:bg-card">
          <AlertCircle className="mx-auto h-8 w-8 text-rose-500" />
          <p className="text-sm text-muted-foreground">{loadError || t('common.unexpectedError')}</p>
          <div className="flex items-center justify-center gap-2">
            <Button onClick={() => { void load(); }} disabled={loading}>{t('common.retry')}</Button>
            <Button variant="outline" onClick={() => window.location.reload()}>{t('activation.reloadPage')}</Button>
          </div>
        </div>
      </div>
    );
  }

  const studentCode = data.student.student_code ?? '—';
  const linkedTeachers = data.linked_teachers;
  // Course-code mode: the card shows exactly the course the search returned.
  // Teacher-code mode: it lists the courses of the teacher the student linked to.
  const visibleCourses: AvailableCourse[] = searchMode === 'course'
    ? (courseResult ? [courseResult] : [])
    : (teacherResult?.courses ?? []);
  const showCoursesCard = searchMode === 'course'
    ? courseResult !== null
    : teacherResult !== null && showTeacherCourses;
  // Only a confirmed (approved) link is a link. A 'prospect' row exists after the
  // buy tap and grants nothing, so it must not be shown as a linked teacher.
  const approvedTeachers = linkedTeachers.filter(lt => lt.status === 'approved');
  const pendingOrders = data.recent_orders.filter(o => o.status === 'pending');
  // Collapsible "pending payment" card: expanded for a single item, collapsed
  // from two items up unless the student opened it.
  const pendingOpen = pendingOpenManual ?? pendingOrders.length <= 1;
  // Phase 14: Split pending orders into session-grouped + standalone.
  // Orders WITH a checkout_session_id should NOT show individual "استكمال الدفع"
  // buttons — they should be paid via the grouped "Complete Payment for All"
  // button (which uses the existing session_id).
  const sessionPendingOrders = pendingOrders.filter(o => o.checkout_session_id);
  const standalonePendingOrders = pendingOrders.filter(o => !o.checkout_session_id);
  // Group session orders by their checkout_session_id
  const sessionGroups = new Map<string, OrderRow[]>();
  for (const o of sessionPendingOrders) {
    const sid = o.checkout_session_id as string;
    if (!sessionGroups.has(sid)) sessionGroups.set(sid, []);
    sessionGroups.get(sid)!.push(o);
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-background p-3 sm:p-6">
      {/* Subtle refresh indicator — shows a thin bar when silently refreshing */}
      {silentRefreshing && (
        <div className="fixed top-0 left-0 right-0 h-0.5 bg-sky-500 z-50 animate-pulse dark:bg-teal-700" />
      )}
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Header */}
        <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-lg bg-teal-700 flex items-center justify-center dark:bg-card/60">
              <KeyRound className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold">{t('activation.pageTitle')}</h1>
              <p className="text-sm text-muted-foreground">{data.student.name ?? data.student.email}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={handleSignOut}>
            <LogOut className="h-4 w-4 me-1" />{t('auth.logout')}
          </Button>
        </motion.div>

        {/* Pending notice */}
        <Card className="border-amber-300 bg-amber-50/60 dark:border-amber-500/30 dark:bg-amber-500/15 dark:bg-teal-700">
          <CardContent className="p-4 flex items-start gap-3">
            <AlertCircle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5 dark:text-white" />
            <div className="text-sm text-amber-900 dark:text-white">
              <p className="font-semibold mb-1">{t('activation.pendingTitle')}</p>
              <p className="text-xs">{t('activation.pendingDesc')}</p>
            </div>
          </CardContent>
        </Card>

        {/* Student Code */}
        <Card className="border-sky-200 bg-sky-50/40 dark:border-border dark:bg-sky-500/15 dark:bg-teal-700">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><KeyRound className="h-4 w-4 text-sky-600 dark:text-white" />{t('activation.studentCode')}</CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex items-center gap-2">
              <code className="flex-1 font-mono text-2xl tracking-widest bg-white dark:bg-none dark:bg-card border border-sky-200 px-3 py-2 rounded text-center">{studentCode}</code>
              <Button size="icon" variant="outline" onClick={() => copy(studentCode, t('activation.studentCode'))} title={t('common.copy')}><Copy className="h-4 w-4" /></Button>
            </div>
          </CardContent>
        </Card>

        {/* Teacher linking */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><LinkIcon className="h-4 w-4 text-sky-600 dark:text-white" />{t('activation.linkWithTeacher')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* Two search modes: teacher code, or course code (which links the teacher too) */}
            <div className="grid grid-cols-2 gap-1 rounded-lg border bg-muted/30 p-1" role="radiogroup">
              {([['teacher', 'activation.searchModeTeacher'], ['course', 'activation.searchModeCourse']] as const).map(([mode, key]) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={searchMode === mode}
                  onClick={() => { setSearchMode(mode); setTeacherCode(''); setCourseResult(null); setTeacherResult(null); setShowTeacherCourses(false); setCourseTeacherCode(''); setSelectedCourses(new Set()); setSelectedPlanIds({}); }}
                  disabled={searchingTeacher || searchingCourse}
                  className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
                    searchMode === mode
                      ? 'bg-card text-foreground shadow-sm border border-border'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {t(key)}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <Input
                value={teacherCode}
                onChange={e => {
                  setTeacherCode(e.target.value.toUpperCase());
                  // A new query clears the previous result: nothing stays on screen.
                  setCourseResult(null);
                  setTeacherResult(null);
                  setShowTeacherCourses(false);
                  setCourseTeacherCode('');
                  setSelectedCourses(new Set());
                  setSelectedPlanIds({});
                }}
                placeholder={searchMode === 'teacher' ? t('activation.teacherCodeExample') : t('activation.courseCodeExample')}
                dir="ltr"
                maxLength={40}
                className="font-mono tracking-widest"
                disabled={searchingTeacher || searchingCourse}
              />
              {searchMode === 'teacher' ? (
                <Button onClick={handleSearchTeacher} disabled={searchingTeacher || !teacherCode.trim()}>
                  {searchingTeacher ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}{t('activation.search')}
                </Button>
              ) : (
                <Button onClick={handleSearchCourse} disabled={searchingCourse || !teacherCode.trim()}>
                  {searchingCourse ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}{t('activation.search')}
                </Button>
              )}
            </div>
            {/* Teacher-code result: photo + name, and the courses only on request */}
            {searchMode === 'teacher' && teacherResult && (
              <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-3 dark:border-border dark:bg-white/5">
                <div className="flex flex-wrap items-center gap-3">
                  <Avatar className="h-11 w-11 shrink-0">
                    <AvatarImage src={teacherResult.teacher.avatar_url ?? undefined} alt={teacherResult.teacher.name ?? ''} />
                    <AvatarFallback>{(teacherResult.teacher.name ?? '?').charAt(0)}</AvatarFallback>
                  </Avatar>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {teacherResult.teacher.name ?? t('activation.theTeacher')}
                    </p>
                    <p className="text-[11px] text-muted-foreground">{t('activation.teacherResultHint')}</p>
                  </div>
                  <Button
                    size="sm"
                    onClick={() => setShowTeacherCourses((v) => !v)}
                    className="w-full shrink-0 bg-sky-700 text-white hover:bg-sky-800 sm:w-auto dark:bg-sky-700 dark:text-white"
                  >
                    {showTeacherCourses ? t('activation.hideTeacherCourses') : t('activation.showTeacherCourses')}
                  </Button>
                </div>
              </div>
            )}

            {approvedTeachers.length > 0 && (
              <div className="space-y-1">
                {approvedTeachers.map((lt, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm bg-emerald-50 border border-emerald-200 rounded-md px-2 py-1.5 dark:bg-emerald-500/15 dark:border-emerald-500/30 dark:bg-sky-700">
                    <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 dark:text-white" />
                    <span className="font-medium">{lt.teacher?.name ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Courses card — renders only after a search returns a result:
            course-code mode shows just the found course, teacher-code mode
            lists that teacher's courses. Hidden entirely before a search. */}
        {showCoursesCard && (
        <Card>
          <CardHeader className="pb-2 flex flex-row items-center justify-between">
            <div>
              <CardTitle className="text-base flex items-center gap-2"><BookOpen className="h-4 w-4 text-sky-600 dark:text-white" />{searchMode === 'course' ? t('activation.courseSearchResultTitle') : t('activation.availableCourses')}</CardTitle>
              <CardDescription className="text-xs">{searchMode === 'course' ? t('activation.courseSearchResultDesc') : t('activation.availableCoursesDesc')}</CardDescription>
            </div>
            <Button variant="ghost" size="icon" onClick={load} title={t('common.refresh')}><RefreshCw className="h-4 w-4" /></Button>
          </CardHeader>
          <CardContent className="space-y-2">
            {visibleCourses.length === 0 ? (
              <div className="text-center text-sm text-muted-foreground py-6">{t('activation.noCoursesAvailable')}</div>
            ) : (
              <>
                {visibleCourses.map(c => {
                  const sub = data.subscriptions?.find(s => s.subject_id === c.id);
                  const isSubActive = sub?.current_period_end && new Date(sub.current_period_end) > new Date();
                  const isSelected = selectedCourses.has(c.id);
                  // v116: plans for this course + the selected plan (if any).
                  const plans = subjectPlans[c.id];
                  const selectedPlanId = selectedPlanIds[c.id] || '';
                  const realPlanRows = (plans ?? []).filter(p => !p.id.startsWith('default-monthly-'));
                  const selectedPlan = selectedPlanId && !selectedPlanId.startsWith('default-monthly-')
                    ? plans?.find(p => p.id === selectedPlanId)
                    : undefined;
                  // The plan the orders API would resolve on its own: the teacher's marked plan,
                  // else the first active one. The selector shows it, so the price on screen is the
                  // price of the plan that will actually be bought.
                  const defaultPlan = realPlanRows.find(p => p.is_default === true) ?? realPlanRows[0];
                  const planInForce = selectedPlan ?? defaultPlan;
                  const fallbackPlan = plans?.find(p => p.id === `default-monthly-${c.id}`);
                  const displayPrice = planInForce
                    ? planInForce.price
                    : (fallbackPlan ? fallbackPlan.price : c.price);
                  // The period word comes from the plan in force. Only a course with no stored plan
                  // at all (the synthetic monthly row) may say "month" without a monthly plan.
                  const planPeriodText = (p: { period_type: string; period_label: string; duration_days: number }) =>
                    p.period_label
                    || ({ monthly: t('activation.periodMonthly'), term: t('activation.periodTerm'), yearly: t('activation.periodYearly'), custom: `${p.duration_days} ${t('activation.periodDay')}` }[p.period_type] || p.period_type);
                  const periodLabel = planInForce
                    ? planPeriodText(planInForce)
                    : t('activation.periodMonthSingular');
                  return (
                    <div key={c.id}
                      className={`flex items-start gap-3 border rounded-md p-3 cursor-pointer transition-colors ${isSelected ? 'border-sky-400 bg-sky-50/40' : 'hover:bg-muted/30'}`}
                      onClick={() => toggleCourse(c.id)}>
                      <div className={`flex h-5 w-5 items-center justify-center rounded border shrink-0 mt-0.5 ${isSelected ? 'bg-sky-600 border-sky-600 text-white dark:bg-sky-600 dark:text-white' : 'border-muted-foreground/40'}`}>
                        {isSelected && <Check className="h-3.5 w-3.5" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold truncate">{c.name}</div>
                        <div className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap">
                          {c.teacher_name && <span>· {c.teacher_name}</span>}
                          {(c.level || c.sub_level) && <span>· {[c.level, c.sub_level].filter(Boolean).join(' / ')}</span>}
                          {isSubActive && sub?.current_period_end && (
                            <Badge variant="default" className="text-[10px] bg-emerald-600 dark:bg-white/10 dark:border dark:border-border">{t('activation.activeUntil')} {new Date(sub.current_period_end).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB')}</Badge>
                          )}
                        </div>
                        {/* v117: plan selector — shows whenever the course has at
                            least ONE stored (non-synthetic) plan, even if only one.
                            Previously required 2+ plans, which meant courses with
                            a single monthly plan showed no dropdown at all — making
                            the student think "no plans exist" even though the API
                            would still resolve the plan server-side. */}
                        {(() => {
                          const realPlans = (plans ?? []).filter(p => !p.id.startsWith('default-monthly-'));
                          if (realPlans.length === 0 || isSubActive) return null;
                          return (
                            <select
                              value={selectedPlanId || defaultPlan?.id || ''}
                              onChange={(e) => {
                                e.stopPropagation();
                                const val = e.target.value;
                                const safeVal = val.startsWith('default-monthly-') ? '' : val;
                                setSelectedPlanIds(prev => ({ ...prev, [c.id]: safeVal }));
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="text-[10px] mt-1.5 rounded border bg-background px-1.5 py-0.5 cursor-pointer max-w-[200px]"
                              dir={direction}
                            >
                              {/* No "default (monthly)" entry: that label named a period the course
                                  may not have. The selector always shows a real plan, and the one it
                                  shows first is the plan the orders API resolves by itself. */}
                              {realPlans.map(p => (
                                <option key={p.id} value={p.id}>
                                  {planPriceText(Number(p.price), p.currency, planPeriodText(p))}
                                </option>
                              ))}
                            </select>
                          );
                        })()}
                      </div>
                      <div className="text-end shrink-0 font-bold text-emerald-700 dark:text-foreground">
                        {displayPrice === 0 ? t('activation.free') : <bdi>{planPriceText(Number(displayPrice), c.currency, periodLabel)}</bdi>}
                      </div>
                    </div>
                  );
                })}
                <Button onClick={handleSubmitOrders} disabled={submitting || selectedCourses.size === 0} className="w-full h-11 bg-teal-700 hover:bg-teal-800 dark:bg-card/60 dark:border dark:border-border">
                  {submitting ? <Loader2 className="h-5 w-5 animate-spin me-2" /> : <CreditCard className="h-5 w-5 me-2" />}
                  {submitting ? t('activation.preparingPayment') : t('activation.continueToPayment', { count: selectedCourses.size })}
                </Button>
              </>
            )}
          </CardContent>
        </Card>
        )}

        {/* Pending orders — "قيد الدفع" list */}
        {pendingOrders.length > 0 && (
          <Card>
            <div
              role="button"
              tabIndex={0}
              aria-expanded={pendingOpen}
              aria-controls="pending-orders-body"
              onClick={() => setPendingOpenManual(!pendingOpen)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setPendingOpenManual(!pendingOpen);
                }
              }}
              className="cursor-pointer select-none rounded-t-xl transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500/40"
            >
              <CardHeader className="pb-2">
                <CardTitle className="text-base flex items-center gap-2">
                  <Clock className="h-4 w-4 text-amber-600 dark:text-foreground" />
                  <span className="flex-1">{t('activation.pendingPaymentCourses')}</span>
                  {!pendingOpen && (
                    <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px]">{pendingOrders.length}</Badge>
                  )}
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ${pendingOpen ? 'rotate-180' : ''}`}
                  />
                </CardTitle>
                <CardDescription className="text-xs">{t('activation.pendingPaymentDesc')}</CardDescription>
              </CardHeader>
            </div>
            <AnimatePresence initial={false}>
              {pendingOpen && (
                <motion.div
                  key="pending-orders-body"
                  id="pending-orders-body"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={reduceMotion ? { duration: 0 } : { duration: 0.25, ease: 'easeInOut' }}
                  className="overflow-hidden"
                >
            <CardContent className="space-y-1">
              {/* ─── Phase 14: Session-grouped pending orders ─── */}
              {/* Orders WITH a checkout_session_id are part of a multi-subject
                  checkout session. They show a SINGLE "Complete Payment for All"
                  button (using the EXISTING session_id) and do NOT show
                  individual "استكمال الدفع" buttons — preventing duplicate
                  payment paths. */}
              {Array.from(sessionGroups.entries()).map(([sessionId, orders]) => {
                if (orders.length === 0) return null;
                const sameCurrency = new Set(orders.map((o) => o.currency)).size === 1;
                if (!sameCurrency) return null;
                const total = orders.reduce((sum, o) => sum + Number(o.amount), 0);
                const currency = orders[0].currency;
                // Check if ANY order in the group has payment initiated
                const anyPaymentInitiated = orders.some(o => !!o.provider_order_ref && o.provider_order_ref.length > 5 && !o.provider_order_ref.startsWith('order_') && !o.provider_order_ref.startsWith('free_'));
                return (
                  <div key={sessionId} className="mb-2 rounded-md border border-teal-200 dark:border-border bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-3 space-y-2">
                    <div className="text-sm font-medium text-teal-800 dark:text-white">
                      {t('student.payment.pendingGroupTitle', { count: orders.length })}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t('student.payment.pendingGroupDesc')}
                    </div>
                    {/* Items preview (course names) */}
                    <div className="text-xs text-muted-foreground space-y-0.5">
                      {orders.map((o) => (
                        <div key={o.id} className="truncate">
                          • {courseNameById.get(o.subject_id) ?? '—'}
                        </div>
                      ))}
                    </div>
                    {/* Total + Pay All button OR "تم الدفع" badge */}
                    <div className="flex items-center justify-between pt-1 border-t border-teal-200 dark:border-border">
                      <div className="text-sm">
                        <span className="text-muted-foreground">{t('student.payment.total')}: </span>
                        <span className="font-bold text-teal-700 dark:text-white font-mono">
                          {total.toFixed(2)} {currency}
                        </span>
                      </div>
                      {anyPaymentInitiated ? (
                        // Payment was initiated → show "تم الدفع — جارٍ التفعيل"
                        <Badge variant="outline" className="text-xs border-emerald-400 text-emerald-700 bg-emerald-50 dark:text-white dark:bg-emerald-500/15 dark:bg-teal-600">
                          <Loader2 className="h-3 w-3 me-1 animate-spin" />
                          {t('activation.paidActivating')}
                        </Badge>
                      ) : (
                        // Payment NOT initiated → show "Complete Payment for All"
                        <Button
                          size="sm"
                          className="h-8 text-xs bg-teal-600 hover:bg-teal-700 text-white dark:bg-teal-600 dark:text-white"
                          onClick={async () => {
                            try {
                              const items = orders.map((o) => ({
                                order_id: o.id,
                                subject_id: o.subject_id,
                                subject_name: courseNameById.get(o.subject_id) ?? '—',
                                amount: Number(o.amount),
                                currency: String(o.currency ?? 'EGP'),
                              }));
                              setPaymentSummaryOrder(null);
                              setSessionItems(items);
                              setSessionId(sessionId);
                              setPaymentSummaryOpen(true);
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : t('student.payment.paymentInitFailed'));
                            }
                          }}
                        >
                          <CreditCard className="h-3 w-3 me-1" />
                          {t('student.payment.completePaymentGroup')}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}

              {/* ─── Phase 14: Standalone pending orders (NOT in a session) ─── */}
              {/* Orders WITHOUT a checkout_session_id can be paid individually
                  via "استكمال الدفع" OR grouped if there are 2+ in the same
                  currency (the "Complete Payment for All" button creates a
                  NEW session for them). */}
              {standalonePendingOrders.length >= 2 && (() => {
                const sameCurrency = new Set(standalonePendingOrders.map((o) => o.currency)).size === 1;
                if (!sameCurrency) return null;
                const total = standalonePendingOrders.reduce((sum, o) => sum + Number(o.amount), 0);
                const currency = standalonePendingOrders[0].currency;
                // Check if ANY standalone order has payment initiated
                const anyPaymentInitiated = standalonePendingOrders.some(o => !!o.provider_order_ref && o.provider_order_ref.length > 5 && !o.provider_order_ref.startsWith('order_') && !o.provider_order_ref.startsWith('free_'));
                return (
                  <div className="mb-2 rounded-md border border-sky-200 dark:border-border bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm p-3 space-y-2">
                    <div className="text-sm font-medium text-sky-800 dark:text-white">
                      {t('student.payment.pendingGroupTitle', { count: standalonePendingOrders.length })}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      {t('student.payment.pendingGroupDesc')}
                    </div>
                    <div className="text-xs text-muted-foreground space-y-0.5">
                      {standalonePendingOrders.map((o) => (
                        <div key={o.id} className="truncate">
                          • {courseNameById.get(o.subject_id) ?? '—'}
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center justify-between pt-1 border-t border-sky-200 dark:border-border">
                      <div className="text-sm">
                        <span className="text-muted-foreground">{t('student.payment.total')}: </span>
                        <span className="font-bold text-sky-700 dark:text-white font-mono">
                          {total.toFixed(2)} {currency}
                        </span>
                      </div>
                      {anyPaymentInitiated ? (
                        <Badge variant="outline" className="text-xs border-emerald-400 text-emerald-700 bg-emerald-50 dark:text-white dark:bg-emerald-500/15 dark:bg-teal-600">
                          <Loader2 className="h-3 w-3 me-1 animate-spin" />
                          {t('activation.paidActivating')}
                        </Badge>
                      ) : (
                        <Button
                          size="sm"
                          className="h-8 text-xs bg-teal-600 hover:bg-teal-700 text-white dark:bg-teal-600 dark:text-white"
                          onClick={async () => {
                            const orderIds = standalonePendingOrders.map((o) => o.id);
                            try {
                              const session = await createCheckoutSession(orderIds, await getCachedAuthHeaders());
                              setPaymentSummaryOrder(null);
                              setSessionItems(session.items);
                              setSessionId(session.session_id);
                              setPaymentSummaryOpen(true);
                            } catch (err) {
                              const message = err instanceof PaymentActionError
                                ? getPaymentActionErrorMessage(err, t('student.payment.paymentInitFailed'))
                                : (err instanceof Error ? err.message : t('student.payment.paymentInitFailed'));
                              toast.error(message);
                            }
                          }}
                        >
                          <CreditCard className="h-3 w-3 me-1" />
                          {t('student.payment.completePaymentGroup')}
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Standalone pending orders — individual "استكمال الدفع" buttons */}
              {/* (ONLY for orders NOT in a session — session orders are
                  covered by the grouped button above) */}
              {standalonePendingOrders.map(o => {
                // If payment was already initiated on Paymob (provider_order_ref
                // is numeric), DON'T show "استكمال الدفع" button — the student
                // already paid. The verify-after-redirect fires automatically
                // and activates the subscription within seconds.
                const paymentInitiated = !!o.provider_order_ref && o.provider_order_ref.length > 5 && !o.provider_order_ref.startsWith('order_') && !o.provider_order_ref.startsWith('free_');
                // v116: detect FREE orders (amount=0 OR provider='free') and show
                // a different badge — they don't need payment, just agent approval.
                const isFreeOrder = Number(o.amount) === 0 || o.provider === 'free';
                // v127: compute plan duration label — use actual days for custom durations
                const planDurationDays = (o as any).plan_duration_days ?? 30;
                const durationLabel = planDurationDays >= 365 ? t('activation.periodYearly') :
                  planDurationDays >= 120 ? t('activation.periodTerm') :
                  planDurationDays >= 60 ? t('activation.periodTwoTerms') :
                  planDurationDays === 30 ? t('activation.periodMonthly') :
                  t('activation.periodDays', { count: planDurationDays });
                // v128: get the official subject price directly from the API
                const officialPrice = (o as any).subject_price != null ? Number((o as any).subject_price) : null;
                return (
                <div key={o.id} className="flex items-center justify-between text-sm border rounded-md px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium truncate">{courseNameById.get(o.subject_id) ?? (o as any).subject_name ?? '—'}</div>
                    <div className="text-xs text-muted-foreground flex items-center gap-1 flex-wrap">
                      <span>{new Date(o.created_at).toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-GB')}</span>
                      {officialPrice != null && officialPrice > 0 && (
                        <span className="text-[10px] text-muted-foreground/70">{t('activation.coursePrice')} {officialPrice.toFixed(2)} {o.currency}</span>
                      )}
                    </div>
                  </div>
                  <div className="text-end shrink-0 flex items-center gap-2">
                    {isFreeOrder ? (
                      // v126: Free order — show "مجاني (duration)" badge + "بانتظار تفعيل"
                      <>
                        <Badge variant="outline" className="text-xs border-sky-300 text-sky-700 bg-sky-50 dark:border-border dark:text-white dark:bg-sky-500/15 dark:bg-teal-600">
                          <Gift className="h-3 w-3 me-1" />
                          {t('activation.freeWithDuration', { duration: durationLabel })}
                        </Badge>
                        <Badge variant="secondary" className="text-xs">
                          <Clock className="h-3 w-3 me-1" />
                          {t('activation.waitingAgentActivation')}
                        </Badge>
                      </>
                    ) : (
                      <>
                        <span className="font-mono text-xs">{Number(o.amount).toFixed(2)} {o.currency}</span>
                        {paymentInitiated ? (
                          // Payment was initiated on Paymob → the student paid.
                          // verify-after-redirect is firing automatically.
                          // Show "تم الدفع — جارٍ التفعيل" with a spinner
                          // (NOT "بانتظار التأكيد" which implies uncertainty).
                          <Badge variant="outline" className="text-xs border-emerald-400 text-emerald-700 bg-emerald-50 dark:text-white dark:bg-emerald-500/15 dark:bg-teal-600">
                            <Loader2 className="h-3 w-3 me-1 animate-spin" />
                            {t('activation.paidActivating')}
                          </Badge>
                        ) : (
                          // Payment NOT initiated → show "استكمال الدفع" button
                          <>
                            <Badge variant="secondary" className="text-xs"><Clock className="h-3 w-3 me-1" />{t('activation.pendingPayment')}</Badge>
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-7 text-xs"
                              onClick={() => {
                                setPaymentSummaryOrder({
                                  orderId: o.id,
                                  subjectName: courseNameById.get(o.subject_id) ?? '—',
                                  amount: Number(o.amount),
                                  currency: String(o.currency ?? 'EGP'),
                                });
                                setSessionItems(null);
                                setSessionId(null);
                                setPaymentSummaryOpen(true);
                              }}
                            >
                              <CreditCard className="h-3 w-3 me-1" />
                              {t('student.payment.completePayment')}
                            </Button>
                          </>
                        )}
                      </>
                    )}
                  </div>
                </div>
                );
              })}
            </CardContent>
                </motion.div>
              )}
            </AnimatePresence>
          </Card>
        )}
      </div>

      {/* ─── Payment Summary Dialog (existing pending order continuation OR consolidated) ─── */}
      {/* Rendered here so it overlays above the activation page content
          when opened. Uses the same dialog + same /pay endpoint as the
          new-order flow in subjects-section.tsx.
          - Single-order mode: `order` is set (one pending order from
            the "استكمال الدفع" button next to each pending order).
          - Multi-subject mode: `sessionItems` + `sessionId` are set
            (created via createCheckoutSession when the student clicks
            "Complete Payment for All" on a group of pending orders). */}
      <PaymentSummaryDialog
        open={paymentSummaryOpen}
        onOpenChange={setPaymentSummaryOpen}
        order={paymentSummaryOrder}
        sessionItems={sessionItems}
        sessionId={sessionId}
        onSessionItemsChange={(updatedItems) => {
          setSessionItems(updatedItems);
          if (updatedItems.length === 0) {
            setSessionId(null);
            setPaymentSummaryOpen(false);
          }
        }}
      />

    </div>
  );
}
