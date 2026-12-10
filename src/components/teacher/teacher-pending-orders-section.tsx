'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { Loader2, Ban, Clock, RefreshCw, Inbox, User, BookOpen, Copy, Search, Gift, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import type { UserProfile } from '@/lib/types';
import MascotLoader from '@/components/shared/mascot-loader';
import TeacherGrantCard from '@/components/teacher/teacher-grant-card';

interface PendingOrder {
  id: string;
  student_id: string;
  subject_id: string;
  amount: number;
  base_amount?: number | null;
  fees_total?: number | null;
  grand_total?: number | null;
  currency: string;
  status: string;
  provider_order_ref: string | null;
  checkout_session_id: string | null;
  created_at: string;
  // v126: add plan_duration_days for free plan duration display
  plan_duration_days?: number | null;
  // Latest manual-activation request on this order (pending / rejected / approved)
  activation_request?: { id: string; status: string; review_note: string | null; created_at: string } | null;
  subject: { id: string; name: string } | null;
  student: { id: string; name: string | null; email: string; student_code: string | null } | null;
}

interface TeacherGrant {
  id: string;
  subject_id: string;
  student_id: string;
  status: string;
  created_at: string | null;
  grant_expires_at: string | null;
  subject: { id: string; name: string } | null;
  student: { id: string; name: string | null; student_code: string | null } | null;
}

interface TeacherPendingOrdersSectionProps {
  profile: UserProfile;
}

/**
 * Teacher's Pending Orders section.
 *
 * Lists all pending orders for the teacher's subjects. Each row has:
 *   - student name + code
 *   - subject name
 *   - amount + currency
 *   - created_at
 *   - «طلب تفعيل يدوي» button (files a request an admin approves; the teacher
 *     cannot activate an order by themselves)
 *   - "إلغاء" button (cancel the order)
 *
 * On activate/cancel success, the list is refreshed.
 */
export default function TeacherPendingOrdersSection({ profile }: TeacherPendingOrdersSectionProps) {
  const { t, locale } = useTranslations();
  const [orders, setOrders] = useState<PendingOrder[]>([]);
  // Seats this teacher handed over themselves. They have no order, so they are
  // listed separately with their own status.
  const [grants, setGrants] = useState<TeacherGrant[]>([]);
  const [loading, setLoading] = useState(true);
  const [actioningOrderId, setActioningOrderId] = useState<string | null>(null);
  // v112: inline search by op code (SUB-XXXXXXXX format OR bare 8-char code
  // OR student name OR subject name). Filters the already-loaded list.
  const [searchQuery, setSearchQuery] = useState('');
  const { confirmDialog, confirm } = useConfirmDialog();
  // Manual activation request dialog (teacher files it, an admin reviews it)
  const [requestTarget, setRequestTarget] = useState<PendingOrder | null>(null);
  const [requestReason, setRequestReason] = useState('');

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/teacher/orders', {
        headers: { ...(await getCachedAuthHeaders()) },
      });
      const json = await res.json();
      if (json.success) {
        setOrders(json.orders ?? []);
        setGrants(json.grants ?? []);
      } else {
        toast.error(json.error || t('pendingOrders.fetchFailed'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  // The teacher no longer activates an order: they file a manual activation
  // request (order + reason) and an admin approves or rejects it.
  const openRequestDialog = (order: PendingOrder) => {
    if (actioningOrderId) return;
    setRequestTarget(order);
    setRequestReason('');
  };

  const submitActivationRequest = async () => {
    if (!requestTarget || actioningOrderId) return;
    const reason = requestReason.trim();
    if (reason.length < 5) {
      toast.error(t('pendingOrders.reasonTooShort'));
      return;
    }
    setActioningOrderId(requestTarget.id);
    try {
      const res = await fetch('/api/teacher/manual-activation-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ orderId: requestTarget.id, reason }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('pendingOrders.requestSent'));
        setRequestTarget(null);
        setRequestReason('');
        await fetchOrders();
      } else {
        toast.error(json.error || t('pendingOrders.requestFailed'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setActioningOrderId(null);
    }
  };

  // Cancel a pending order
  const cancelOrder = async (orderId: string) => {
    if (actioningOrderId) return;
    const ok = await confirm({
      title: t('pendingOrders.confirmCancelTitle'),
      description: t('pendingOrders.confirmCancelDesc'),
      confirmLabel: t('pendingOrders.confirmCancelButton'),
      cancelLabel: t('pendingOrders.back'),
      variant: 'destructive',
    });
    if (!ok) return;
    setActioningOrderId(orderId);
    try {
      const res = await fetch(`/api/teacher/orders/${orderId}/cancel`, {
        method: 'POST',
        headers: { ...(await getCachedAuthHeaders()) },
      });
      const json = await res.json();
      if (json.success) {
        toast.success(json.message || t('pendingOrders.cancelSuccess'));
        await fetchOrders(); // refresh
      } else {
        toast.error(json.error || t('pendingOrders.cancelFailed'));
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setActioningOrderId(null);
    }
  };

  // v113: client-side filter — search by payment_order_id (provider_order_ref),
  // student name, student email, student_code, subject name, OR provider reference.
  // Replaces the old SUB-XXXXXXXX format search.
  const filteredOrders = useMemo<PendingOrder[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return orders;
    return orders.filter((o) => {
      const orderRef = (o.provider_order_ref ?? '').toLowerCase();
      const orderId = (o.id ?? '').toLowerCase();
      const studentName = (o.student?.name ?? '').toLowerCase();
      const studentEmail = (o.student?.email ?? '').toLowerCase();
      const studentCode = (o.student?.student_code ?? '').toLowerCase();
      const subjectName = (o.subject?.name ?? '').toLowerCase();
      return (
        orderRef.includes(q) ||
        orderId.startsWith(q) ||
        studentName.includes(q) ||
        studentEmail.includes(q) ||
        studentCode.includes(q) ||
        subjectName.includes(q)
      );
    });
  }, [orders, searchQuery]);

  // The counter has to agree with what the teacher sees: pending orders plus
  // grants still waiting for an administrator.
  const pendingTotal = orders.length + grants.filter((g) => g.status === 'pending').length;

  return (
    <div className="space-y-4 p-3 sm:p-6 max-w-6xl mx-auto">
      {/* Header */}
      <header className="flex items-start gap-3 flex-wrap">
        <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-amber-500 to-orange-500 flex items-center justify-center shadow-lg shrink-0 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
          <Clock className="h-5 w-5 text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-xl font-bold">{t('pendingOrders.title')}</h1>
            {/* The pending counter lives in the header now, so it is visible on
                every tab: pending orders plus grants still waiting for an admin. */}
            <Badge
              variant="secondary"
              className="bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground"
            >
              {t('pendingOrders.pendingCount', { count: pendingTotal })}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {t('pendingOrders.subtitle')}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={fetchOrders} disabled={loading}>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          {t('pendingOrders.refresh')}
        </Button>
      </header>

      {/* v113: removed PaymentCodeSearchBox (SUB-XXXXXXXX search) —
          unified search is now inline in the orders list header below. */}

      {/* One tab per block. The blocks used to sit stacked on one page and
          their borders crossed; as tabs they never share space. */}
      <Tabs defaultValue="orders" className="gap-3">
        <TabsList className="h-auto w-full flex-wrap justify-start gap-1 rounded-xl border bg-card p-1">
          <TabsTrigger value="orders" className="gap-1.5 text-xs font-bold sm:text-sm">
            <Inbox className="h-4 w-4" />
            {t('pendingOrders.ordersTitle')}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-muted-foreground">
              {orders.length}
            </span>
          </TabsTrigger>
          <TabsTrigger value="grants" className="gap-1.5 text-xs font-bold sm:text-sm">
            <Send className="h-4 w-4" />
            {t('pendingOrders.grantsTitle')}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-muted-foreground">
              {grants.length}
            </span>
          </TabsTrigger>
          <TabsTrigger value="grant" className="gap-1.5 text-xs font-bold sm:text-sm">
            <Gift className="h-4 w-4" />
            {t('pendingOrders.grantFormTitle')}
          </TabsTrigger>
        </TabsList>

        {/* Grants this teacher sent, with their status */}
        <TabsContent value="grants" className="mt-0">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Gift className="h-4 w-4" />
            {t('pendingOrders.grantsTitle')}
            <Badge variant="secondary" className="bg-sky-100 text-sky-700 dark:bg-white/10 dark:text-foreground">
              {grants.length}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {grants.length === 0 ? (
            <p className="px-4 py-6 text-sm text-muted-foreground">{t('pendingOrders.grantsEmpty')}</p>
          ) : (
            <div className="divide-y">
              {grants.map((g) => {
                const statusLabel = g.status === 'approved'
                  ? t('pendingOrders.grantStatusApproved')
                  : g.status === 'rejected'
                    ? t('pendingOrders.grantStatusRejected')
                    : t('pendingOrders.grantStatusPending');
                const statusClass = g.status === 'approved'
                  ? 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground'
                  : g.status === 'rejected'
                    ? 'bg-rose-100 text-rose-700 dark:bg-white/10 dark:text-foreground'
                    : 'bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground';
                return (
                  <div key={g.id} className="flex items-start justify-between gap-3 px-4 py-3 flex-wrap">
                    <div className="flex flex-col gap-1 min-w-0">
                      <div className="flex items-center gap-2 text-sm flex-wrap">
                        <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        <span className="font-medium truncate">{g.student?.name ?? '—'}</span>
                        {g.student?.student_code && (
                          <Badge variant="outline" className="text-xs font-mono">{g.student.student_code}</Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
                        <BookOpen className="h-3 w-3 shrink-0" />
                        <span className="truncate">{g.subject?.name ?? '—'}</span>
                        {g.created_at && (
                          <>
                            <span>·</span>
                            <span>{t('pendingOrders.grantDate')} {new Date(g.created_at).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB')}</span>
                          </>
                        )}
                        {g.status === 'approved' && g.grant_expires_at && (
                          <>
                            <span>·</span>
                            <span>{t('pendingOrders.grantExpires')} {new Date(g.grant_expires_at).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB')}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <Badge variant="secondary" className={statusClass}>{statusLabel}</Badge>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

        </TabsContent>

        {/* Grant form: one seat on one of the teacher's own courses */}
        <TabsContent value="grant" className="mt-0">
          <TeacherGrantCard />
        </TabsContent>

        {/* Orders list */}
        <TabsContent value="orders" className="mt-0">
      <Card>
        <CardHeader className="pb-3">
          {/* v112: header with title + total count badge + inline search */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base flex items-center gap-2">
                {t('pendingOrders.ordersTitle')}
                <Badge
                  variant="secondary"
                  className="bg-amber-100 text-amber-700 dark:bg-white/10 dark:text-foreground"
                >
                  {filteredOrders.length} / {orders.length}
                </Badge>
              </CardTitle>
              {searchQuery && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setSearchQuery('')}
                >
                  {t('pendingOrders.clearSearch')}
                </Button>
              )}
            </div>
            {/* v113: unified inline search field — searches by payment_order_id,
                student name/email/code, subject name. Replaces the old
                SUB-XXXXXXXX format search. */}
            <div className="relative max-w-md">
              <Search className="absolute top-1/2 -translate-y-1/2 start-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('pendingOrders.searchPlaceholder')}
                className="h-9 ps-8"
                aria-label={t('pendingOrders.searchAria')}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <MascotLoader kind="book" size={72} />
            </div>
          ) : orders.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Inbox className="h-12 w-12 text-muted-foreground/40 mb-2" />
              <p className="text-sm text-muted-foreground">
                {t('pendingOrders.emptyOrders')}
              </p>
            </div>
          ) : filteredOrders.length === 0 ? (
            /* v112: empty-state when search filters out everything */
            <div className="flex flex-col items-center justify-center py-12 gap-2 text-center">
              <Search className="h-6 w-6 text-muted-foreground opacity-50" />
              <p className="text-sm text-muted-foreground">{t('pendingOrders.emptySearch')}</p>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={() => setSearchQuery('')}
              >
                {t('pendingOrders.clearSearch')}
              </Button>
            </div>
          ) : (
            <div className="divide-y">
              {filteredOrders.map((o) => (
                <div
                  key={o.id}
                  className="flex items-start justify-between gap-3 px-4 py-3 hover:bg-muted/30 flex-wrap"
                >
                  {/* Left: student + subject info */}
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="flex flex-col gap-1 min-w-0">
                      {/* Student */}
                      <div className="flex items-center gap-2 text-sm flex-wrap">
                        <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        <span className="font-medium truncate">
                          {o.student?.name ?? '—'}
                        </span>
                        {o.student?.student_code && (
                          <Badge variant="outline" className="text-xs font-mono">
                            {o.student.student_code}
                          </Badge>
                        )}
                        <span className="text-xs text-muted-foreground" dir="ltr">
                          {o.student?.email}
                        </span>
                      </div>
                      {/* Subject */}
                      <div className="flex items-center gap-2 text-xs text-muted-foreground flex-wrap">
                        <BookOpen className="h-3 w-3 shrink-0" />
                        <span className="truncate">{o.subject?.name ?? '—'}</span>
                        <span>·</span>
                        <span>{new Date(o.created_at).toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-GB')}</span>
                        {o.checkout_session_id && (
                          <Badge variant="secondary" className="text-xs">
                            {t('pendingOrders.unifiedPayment')}
                          </Badge>
                        )}
                      </div>
                      {/* v113: payment_order_id display — replaces old SUB-XXXXXXXX code.
                          Shows the real Paymob Order ID (from provider_order_ref)
                          when available. Falls back to UUID-short when not. */}
                      {(() => {
                        const INTERNAL_PREFIXES = ['order_', 'free_', 'manual_', 'force_', 'backfill_', 'verify_', 'gateway_', 'internal:', 'redirect_', 'timefallback_', 'pi_test_', 'pi_live_'];
                        const raw = o.provider_order_ref;
                        // Only the gateway's own reference is meaningful here.
                        // Anything internal reads as «—» instead of a code the
                        // teacher would try to quote to support.
                        const displayCode = raw && !INTERNAL_PREFIXES.some(p => raw.startsWith(p))
                          ? raw
                          : '—';
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              try {
                                navigator.clipboard?.writeText(displayCode);
                                toast.success(t('pendingOrders.codeCopied', { code: displayCode }));
                              } catch { toast.error(t('pendingOrders.copyFailed')); }
                            }}
                            className="text-xs font-mono text-sky-700 dark:text-foreground hover:underline inline-flex items-center gap-1 self-start"
                            title={t('pendingOrders.copyTitle')}
                          >
                            <span className="font-bold">{t('pendingOrders.orderIdLabel')}:</span>
                            <span className="bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm px-1.5 py-0.5 rounded inline-flex items-center gap-1">
                              {displayCode}
                              <Copy className="h-2.5 w-2.5" />
                            </span>
                          </button>
                        );
                      })()}
                    </div>
                  </div>

                  {/* Right: amount + payment status + actions */}
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    {/* v123/v126: show base + fees = total (when available) */}
                    {(() => {
                      const isFree = !o.amount || o.amount === 0;
                      if (isFree) {
                        // v127: show "مجاني" + plan duration (actual days for custom)
                        const durationDays = o.plan_duration_days ?? 30;
                        const durationLabel = durationDays >= 365 ? t('pendingOrders.durYearly') :
                          durationDays >= 120 ? t('pendingOrders.durTerm') :
                          durationDays >= 60 ? t('pendingOrders.durTwoTerms') :
                          durationDays === 30 ? t('pendingOrders.durMonthly') :
                          t('pendingOrders.durDays', { days: durationDays });
                        return (
                          <Badge variant="outline" className="text-[10px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-white/10 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                            <Gift className="h-3 w-3 me-1" />
                            {t('pendingOrders.freeWithDuration', { duration: durationLabel })}
                          </Badge>
                        );
                      }
                      const base = o.base_amount != null ? Number(o.base_amount) : null;
                      const fees = o.fees_total != null ? Number(o.fees_total) : null;
                      if (base !== null && fees !== null && fees > 0) {
                        return (
                          <div className="flex flex-col items-end gap-0.5">
                            <span className="text-[9px] text-muted-foreground font-mono">
                              {t('pendingOrders.basePlusFees', { base: base.toFixed(2), fees: fees.toFixed(2) })}
                            </span>
                            <span className="text-sm font-mono font-semibold">
                              {Number(o.amount).toFixed(2)} {o.currency}
                            </span>
                          </div>
                        );
                      }
                      return (
                        <span className="text-sm font-mono font-semibold">
                          {Number(o.amount).toFixed(2)} {o.currency}
                        </span>
                      );
                    })()}
                    {/* v123: payment status badge with session awareness */}
                    {(() => {
                      const isFree = !o.amount || o.amount === 0;
                      if (isFree) return null;
                      // v123: check if THIS order has a real Paymob ref
                      const hasOwnRef = !!o.provider_order_ref &&
                        o.provider_order_ref.length > 5 &&
                        !o.provider_order_ref.startsWith('order_') &&
                        !o.provider_order_ref.startsWith('free_');
                      // v123: check if this order is part of a session where
                      // another order (the first one) has a Paymob ref
                      const hasSessionRef = !!o.checkout_session_id && orders.some(other =>
                        other.checkout_session_id === o.checkout_session_id &&
                        other.id !== o.id &&
                        !!other.provider_order_ref &&
                        other.provider_order_ref.length > 5 &&
                        !other.provider_order_ref.startsWith('order_') &&
                        !other.provider_order_ref.startsWith('free_')
                      );
                      const paymentInitiated = hasOwnRef || hasSessionRef;
                      if (paymentInitiated) {
                        const sessionOrder = orders.find(other =>
                          other.checkout_session_id === o.checkout_session_id &&
                          other.id !== o.id &&
                          !!other.provider_order_ref &&
                          other.provider_order_ref.length > 5 &&
                          !other.provider_order_ref.startsWith('order_') &&
                          !other.provider_order_ref.startsWith('free_')
                        );
                        const ref = hasOwnRef ? o.provider_order_ref! : (sessionOrder?.provider_order_ref ?? '—');
                        const refLabel = hasOwnRef ? t('pendingOrders.orderIdLabel') : t('pendingOrders.orderIdSession');
                        const timestamp = new Date(o.created_at).toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-GB', {
                          day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
                        });
                        return (
                          <div className="flex flex-col items-end gap-0.5">
                            <Badge variant="outline" className="text-[9px] border-amber-400 text-amber-700 bg-amber-50 dark:text-foreground dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border">
                              <Clock className="h-2.5 w-2.5 me-0.5" />
                              {t('pendingOrders.paymentStartedBadge')}
                            </Badge>
                            {/* The order's own Paymob number is already shown (blue) below, so only show the session reference here. */}
                            {!hasOwnRef && (
                              <span className="text-[9px] text-muted-foreground font-mono" dir="ltr" title={ref || ''}>
                                {refLabel}: {ref && ref.length > 18 ? ref.slice(0, 18) + '…' : ref}
                              </span>
                            )}
                            <span className="text-[9px] text-muted-foreground">{timestamp}</span>
                          </div>
                        );
                      }
                      return (
                        <Badge variant="outline" className="text-[9px] border-amber-400 text-amber-700 bg-amber-50 dark:text-foreground dark:bg-white/10 dark:bg-white/10 dark:border dark:border-border">
                          <Clock className="h-2.5 w-2.5 me-0.5" />
                          {t('pendingOrders.awaitingPayment')}
                        </Badge>
                      );
                    })()}
                    <div className="flex items-center gap-1">
                      {o.activation_request?.status === 'pending' && (
                        <Badge variant="outline" className="text-[9px] border-sky-400 text-sky-700 bg-sky-50 dark:text-foreground dark:bg-white/10 dark:border-border">
                          <Clock className="h-2.5 w-2.5 me-0.5" />
                          {t('pendingOrders.activationRequestPending')}
                        </Badge>
                      )}
                      {o.activation_request?.status === 'rejected' && (
                        <Badge
                          variant="outline"
                          className="text-[9px] border-red-300 text-red-700 bg-red-50 dark:text-foreground dark:bg-white/10 dark:border-border"
                          title={o.activation_request.review_note ?? undefined}
                        >
                          <Ban className="h-2.5 w-2.5 me-0.5" />
                          {t('pendingOrders.activationRequestRejected')}
                        </Badge>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 px-3 text-xs gap-1 border-emerald-300 text-emerald-700 dark:text-foreground hover:bg-emerald-50 dark:hover:bg-emerald-900/30 dark:border-border"
                        disabled={actioningOrderId === o.id || o.activation_request?.status === 'pending'}
                        onClick={() => openRequestDialog(o)}
                        title={t('pendingOrders.requestManualActivationTitle')}
                      >
                        {actioningOrderId === o.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Send className="h-3.5 w-3.5" />
                        )}
                        {t('pendingOrders.requestManualActivation')}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 px-3 text-xs gap-1 border-red-300 text-red-700 dark:text-rose-300 hover:bg-red-50 dark:hover:bg-red-900/30 dark:border-rose-500/30"
                        disabled={actioningOrderId === o.id}
                        onClick={() => cancelOrder(o.id)}
                        title={t('pendingOrders.cancelOrderTitle')}
                      >
                        <Ban className="h-3.5 w-3.5" />
                        {t('pendingOrders.cancelButton')}
                      </Button>

                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
        </TabsContent>
      </Tabs>

      <Dialog
        open={!!requestTarget}
        onOpenChange={(open) => {
          if (!open && !actioningOrderId) {
            setRequestTarget(null);
            setRequestReason('');
          }
        }}
      >
        <DialogContent className="max-w-md" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
          <DialogHeader>
            <DialogTitle>{t('pendingOrders.requestDialogTitle')}</DialogTitle>
            <DialogDescription>{t('pendingOrders.requestDialogDesc')}</DialogDescription>
          </DialogHeader>
          {requestTarget && (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2 rounded-md border p-2">
                <span className="text-muted-foreground">{t('pendingOrders.requestStudent')}</span>
                <span className="font-medium">{requestTarget.student?.name ?? requestTarget.student?.email ?? '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-md border p-2">
                <span className="text-muted-foreground">{t('pendingOrders.requestSubject')}</span>
                <span className="font-medium">{requestTarget.subject?.name ?? '—'}</span>
              </div>
              <div className="flex items-center justify-between gap-2 rounded-md border p-2">
                <span className="text-muted-foreground">{t('pendingOrders.requestAmount')}</span>
                <span className="font-medium">
                  {(requestTarget.grand_total ?? requestTarget.amount).toLocaleString('en-US')} {requestTarget.currency}
                </span>
              </div>
              <div className="space-y-1 pt-1">
                <label htmlFor="activation-request-reason" className="mb-2 block text-xs font-medium">
                  {t('pendingOrders.requestReasonLabel')}
                </label>
                <Textarea
                  id="activation-request-reason"
                  value={requestReason}
                  onChange={(e) => setRequestReason(e.target.value)}
                  placeholder={t('pendingOrders.requestReasonPlaceholder')}
                  rows={3}
                  maxLength={500}
                  className="text-xs"
                />
                <p className="text-[10px] text-muted-foreground">{requestReason.trim().length}/500</p>
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => { setRequestTarget(null); setRequestReason(''); }}
              disabled={!!actioningOrderId}
            >
              {t('pendingOrders.back')}
            </Button>
            <Button
              size="sm"
              onClick={submitActivationRequest}
              disabled={!!actioningOrderId || requestReason.trim().length < 5}
              className="gap-1"
            >
              {actioningOrderId ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              {t('pendingOrders.requestSubmit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}
