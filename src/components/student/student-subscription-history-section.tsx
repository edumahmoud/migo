'use client';

import { useState, useEffect, useCallback } from 'react';
import { Loader2, History, RefreshCw, Search, BookOpen, Filter, Copy, FileDown, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { useTranslations } from '@/i18n/use-translations';
import type { UserProfile } from '@/lib/types';
import { useReceiptViewer } from '@/components/shared/receipt-viewer';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import MascotLoader from '@/components/shared/mascot-loader';

interface OrderHistory {
  id: string;
  subject_id: string;
  amount: number;
  currency: string;
  status: string;
  provider_order_ref: string | null;
  transaction_id?: string | null;
  checkout_session_id: string | null;
  created_at: string;
  paid_at: string | null;
  activated_at: string | null;
  plan_duration_days?: number | null;
  subject: { id: string; name: string; price: number } | null;
}

interface StudentSubscriptionHistorySectionProps {
  profile: UserProfile;
}

/**
 * Student's Subscription History section.
 *
 * Shows ALL the student's orders (pending, paid, cancelled, failed,
 * refunded) with full details. Each order has a unique payment code
 * (e.g., "SUB-73998EA0") that the student can copy and share with
 * support/teacher for fast lookup.
 *
 * Includes a search box to filter by payment code OR subject name.
 *
 * This is the student's "all my subscriptions" view — unlike the
 * "Pending Subscriptions" section which only shows pending ones.
 */
export default function StudentSubscriptionHistorySection({ profile }: StudentSubscriptionHistorySectionProps) {
  const { t, locale } = useTranslations();
  const { open: openReceipt, viewer: receiptViewer } = useReceiptViewer();
  const [orders, setOrders] = useState<OrderHistory[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'paid' | 'cancelled' | 'failed'>('all');
  // Student refund requests: one per purchase, status shown on the row.
  const [refundRequests, setRefundRequests] = useState<Record<string, { id: string; status: string; executionStatus?: string | null }>>({});
  const [requestWindowHours, setRequestWindowHours] = useState(48);
  const [requestingId, setRequestingId] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    try {
      // v129: use the server-side API endpoint instead of direct supabase
      // query. The API uses supabaseServer (service role) which bypasses
      // RLS on the subjects table — this fixes "مقرر غير معروف" where
      // students couldn't see subject names because RLS blocked the
      // subjects SELECT for students without enrollment.
      const { getCachedAuthHeaders } = await import('@/lib/client-auth');
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/student/orders/history', { headers });
      const json = await res.json();

      if (!json.success) {
        toast.error(json.error || t('subscriptionHistory.fetchFailed'));
        return;
      }

      const ordersData = json.orders ?? [];
      if (ordersData.length === 0) {
        setOrders([]);
        return;
      }

      setOrders(ordersData as OrderHistory[]);

      // Refund requests + the request window, in the same round trip.
      try {
        const rRes = await fetch('/api/student/refund-requests', { headers });
        const rJson = await rRes.json();
        if (rJson.success) {
          const map: Record<string, { id: string; status: string; executionStatus?: string | null }> = {};
          for (const r of (rJson.requests ?? []) as Array<{ id: string; order_id: string; status: string; execution_status?: string | null }>) {
            map[r.order_id] = { id: r.id, status: r.status, executionStatus: r.execution_status ?? null };
          }
          setRefundRequests(map);
          const w = Number(rJson.window_hours);
          if (Number.isFinite(w) && w >= 1) setRequestWindowHours(w);
        }
      } catch {
        // The history still renders without the request state.
      }
    } catch (err) {
      console.error('[sub-history] fetch failed:', err);
      toast.error(t('common.unexpectedError'));
    } finally {
      setLoading(false);
    }
  }, [profile.id]);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  // Filter orders based on search + status
  const filteredOrders = orders.filter((o) => {
    // Status filter
    if (statusFilter !== 'all' && o.status !== statusFilter) return false;
    // v113: search by payment_order_id (provider_order_ref) or subject name
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const orderRef = (o.provider_order_ref ?? '').toLowerCase();
      const orderId = (o.id ?? '').toLowerCase().slice(0, 8);
      const subjectName = (o.subject?.name ?? '').toLowerCase();
      const txId = (o.transaction_id ?? '').toLowerCase();
      if (!txId.includes(q) && !orderRef.includes(q) && !orderId.includes(q) && !subjectName.includes(q)) return false;
    }
    return true;
  });

  const copyCode = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      toast.success(t('subscriptionHistory.codeCopied', { code }));
    } catch {
      toast.error(t('subscriptionHistory.copyFailed'));
    }
  };

  const statusBadgeVariant = (status: string) => {
    switch (status) {
      case 'paid': return 'default';
      case 'pending': return 'secondary';
      case 'cancelled': return 'destructive';
      case 'failed': return 'destructive';
      case 'refunded': return 'outline';
      default: return 'secondary';
    }
  };

  const statusLabel = (status: string) => {
    switch (status) {
      case 'paid': return t('subscriptionHistory.statusPaid');
      case 'pending': return t('subscriptionHistory.statusPending');
      case 'cancelled': return t('subscriptionHistory.statusCancelled');
      case 'failed': return t('subscriptionHistory.statusFailed');
      case 'refunded': return t('subscriptionHistory.statusRefunded');
      default: return status;
    }
  };

  /** Ask for a refund — this only files the request; the money is not moved here. */
  const requestRefund = async (order: OrderHistory) => {
    const ok = await confirm({
      title: t('refundRequests.confirmTitle'),
      description: t('refundRequests.confirmDesc'),
      details: [
        { label: t('subscriptionHistory.unknownCourse'), value: order.subject?.name ?? '—' },
        { label: t('subscriptionHistory.totalPaidLabel'), value: `${Number(order.amount ?? 0).toFixed(2)} ${order.currency}` },
      ],
      confirmLabel: t('refundRequests.confirmLabel'),
      cancelLabel: t('common.cancel'),
    });
    if (!ok) return;
    setRequestingId(order.id);
    try {
      const { getCachedAuthHeaders } = await import('@/lib/client-auth');
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/student/refund-requests', {
        method: 'POST',
        headers,
        body: JSON.stringify({ order_id: order.id }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('refundRequests.fail'));
        return;
      }
      setRefundRequests((prev) => ({ ...prev, [order.id]: { id: json.request?.id ?? '', status: 'pending' } }));
      toast.success(t('refundRequests.sent'));
    } catch {
      toast.error(t('refundRequests.fail'));
    } finally {
      setRequestingId(null);
    }
  };

  return (
    <div className="space-y-4 p-3 sm:p-6 max-w-5xl mx-auto">
      {/* Header */}
      <header className="flex items-start gap-3 flex-wrap">
        <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-sky-500 to-indigo-500 flex items-center justify-center shadow-lg shrink-0 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
          <History className="h-5 w-5 text-white" />
        </div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-bold">{t('subscriptionHistory.title')}</h1>
          <p className="text-sm text-muted-foreground">
            {t('subscriptionHistory.subtitle')}
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={fetchOrders} disabled={loading}>
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
          {t('subscriptionHistory.refresh')}
        </Button>
      </header>

      {/* Search + filter */}
      <Card>
        <CardContent className="p-3 space-y-3">
          <div className="flex gap-2 flex-wrap">
            <div className="flex-1 min-w-[200px] relative">
              <Search className="absolute start-2 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('subscriptionHistory.searchPlaceholder')}
                className="ps-8"
              />
            </div>
            <div className="flex items-center gap-1">
              <Filter className="h-4 w-4 text-muted-foreground" />
              {(['all', 'pending', 'paid', 'cancelled', 'failed'] as const).map((s) => (
                <Button
                  key={s}
                  size="sm"
                  variant={statusFilter === s ? 'default' : 'outline'}
                  className="h-8 px-2 text-xs"
                  onClick={() => setStatusFilter(s)}
                >
                  {s === 'all' ? t('subscriptionHistory.filterAll') : statusLabel(s)}
                </Button>
              ))}
            </div>
          </div>
          <div className="text-xs text-muted-foreground">
            {t('subscriptionHistory.resultCount', { shown: filteredOrders.length, total: orders.length })}
          </div>
        </CardContent>
      </Card>

      {/* Orders list */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">{t('subscriptionHistory.ordersTitle')}</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <MascotLoader kind="book" size={72} />
            </div>
          ) : filteredOrders.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <History className="h-12 w-12 text-muted-foreground/40 mb-2" />
              <p className="text-sm text-muted-foreground">
                {orders.length === 0
                  ? t('subscriptionHistory.emptyHistory')
                  : t('subscriptionHistory.emptySearch')}
              </p>
            </div>
          ) : (
            <div className="divide-y">
              {filteredOrders.map((o) => {
                const subjectPrice = Number(o.subject?.price ?? 0);
                const totalPaid = Number(o.amount ?? 0);
                const hasTransaction = o.status === 'paid' && !!o.transaction_id;
                // The order code the admin and the teacher see: the first 8 characters of the
                // order id, upper-cased (e.g. 687F8BE0).
                const orderCode = o.id.length >= 8 ? o.id.slice(0, 8).toUpperCase() : o.id;
                // v127: compute plan duration label
                const durationDays = o.plan_duration_days ?? 30;
                const durationLabel = durationDays >= 365 ? t('subscriptionHistory.durYearly') :
                  durationDays >= 120 ? t('subscriptionHistory.durTerm') :
                  durationDays >= 60 ? t('subscriptionHistory.durTwoTerms') :
                  durationDays === 30 ? t('subscriptionHistory.durMonthly') :
                  t('subscriptionHistory.durDays', { days: durationDays });
                return (
                  <div
                    key={o.id}
                    className="px-4 py-3 hover:bg-muted/30"
                  >
                    {/* v113: Redesigned transaction details card —
                        clean grid layout showing all key info. */}
                    <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
                      <div className="flex items-center gap-2">
                        <BookOpen className="h-4 w-4 text-muted-foreground shrink-0" />
                        <span className="font-medium truncate">
                          {o.subject?.name ?? t('subscriptionHistory.unknownCourse')}
                        </span>
                      </div>
                      <Badge variant={statusBadgeVariant(o.status)} className="text-xs">
                        {statusLabel(o.status)}
                      </Badge>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                      {/* Date + Time */}
                      <div>
                        <span className="text-muted-foreground">{t('subscriptionHistory.dateLabel')}</span>
                        <p className="font-medium" dir="ltr">
                          {new Date(o.created_at).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB')}
                          {' '}
                          <span className="text-muted-foreground">
                            {new Date(o.created_at).toLocaleTimeString(locale === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })}
                          </span>
                        </p>
                      </div>
                      {/* Payment gateway + Order ID */}
                      <div>
                        <span className="text-muted-foreground">{t('subscriptionHistory.gatewayLabel')}</span>
                        <p className="font-medium">Paymob</p>
                      </div>
                      {/* A paid order shows the gateway transaction number (same rule as the
                          receipt). Every other order has no transaction, so it shows the order
                          number instead — the same code the admin and the teacher see, so the
                          student can quote it when following up. */}
                      <div>
                        <p className="text-muted-foreground">
                          {hasTransaction ? t('subscriptionHistory.transactionIdLabel') : t('subscriptionHistory.orderIdLabel')}
                        </p>
                        <button
                          type="button"
                          onClick={() => copyCode(hasTransaction ? (o.transaction_id as string) : orderCode)}
                          className="font-mono text-sky-700 dark:text-foreground hover:underline inline-flex items-center gap-1 break-all text-start"
                          title={t('subscriptionHistory.copyTitle')}
                        >
                          {hasTransaction ? o.transaction_id : orderCode}
                          <Copy className="h-2.5 w-2.5 shrink-0" />
                        </button>
                      </div>
                      {/* Subject base price */}
                      <div>
                        <span className="text-muted-foreground">{t('subscriptionHistory.coursePriceLabel')}</span>
                        <p className="font-medium font-mono">{subjectPrice.toFixed(2)} {o.currency}</p>
                      </div>
                      {/* Total paid */}
                      <div>
                        <span className="text-muted-foreground">{t('subscriptionHistory.totalPaidLabel')}</span>
                        <p className="font-bold font-mono text-emerald-700 dark:text-foreground">
                          {totalPaid.toFixed(2)} {o.currency}
                        </p>
                      </div>
                      {o.checkout_session_id && (
                        <div>
                          <span className="text-muted-foreground">{t('subscriptionHistory.paymentTypeLabel')}</span>
                          <p className="font-medium">{t('subscriptionHistory.unifiedPayment')}</p>
                        </div>
                      )}
                      {/* v127: Plan duration */}
                      <div>
                        <span className="text-muted-foreground">{t('subscriptionHistory.durationLabel')}</span>
                        <p className="font-medium">{durationLabel}</p>
                      </div>
                    </div>
                    {o.status === 'paid' && (
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-8 gap-1.5 text-xs"
                          onClick={async () => {
                            await openReceipt(`/api/student/orders/${o.id}/receipt`, locale === 'en' ? 'en' : 'ar');
                          }}
                        >
                          <FileDown className="h-3.5 w-3.5" />
                          {locale === 'en' ? 'View / download receipt' : 'عرض / تنزيل الإيصال'}
                        </Button>
                        {refundRequests[o.id] ? (
                          <Badge
                            variant={
                              refundRequests[o.id].status === 'refunded'
                                ? 'default'
                                : refundRequests[o.id].status === 'approved'
                                  ? (refundRequests[o.id].executionStatus === 'failed' ? 'destructive' : 'secondary')
                                  : refundRequests[o.id].status === 'rejected'
                                    ? 'outline'
                                    : 'secondary'
                            }
                            className={`text-xs ${refundRequests[o.id].status === 'refunded' ? 'bg-emerald-600 text-white hover:bg-emerald-600' : ''}`}
                          >
                            {refundRequests[o.id].status === 'refunded'
                              ? t('refundRequests.refunded')
                              : refundRequests[o.id].status === 'approved'
                                ? (refundRequests[o.id].executionStatus === 'failed'
                                    ? t('refundRequests.approvedFailed')
                                    : t('refundRequests.approved'))
                                : refundRequests[o.id].status === 'rejected'
                                  ? t('refundRequests.rejected')
                                  : t('refundRequests.pending')}
                          </Badge>
                        ) : (
                          (() => {
                            const anchor = o.activated_at || o.paid_at;
                            const withinWindow = anchor
                              ? Date.now() - new Date(anchor).getTime() <= requestWindowHours * 3600_000
                              : false;
                            if (!withinWindow) return null;
                            return (
                              <Button
                                variant="outline"
                                size="sm"
                                className="h-8 gap-1.5 text-xs"
                                onClick={() => requestRefund(o)}
                                disabled={requestingId === o.id}
                              >
                                {requestingId === o.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
                                {t('refundRequests.button')}
                              </Button>
                            );
                          })()
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
      {receiptViewer}
      {confirmDialog}
    </div>
  );
}
