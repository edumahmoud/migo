'use client';

// =====================================================
// AdminPayoutsSection — v112 improved layout + op-code search
// =====================================================
// Enhancements over the original:
//   1. Inline search field — searches by reference (provider OR
//      internal), teacher_id (for the bare UUID), masked method,
//      amount, or status label. Filters the already-loaded list
//      without a server round-trip.
//   2. Total count badge in the header (filtered / total).
//   3. Centered column headers + cell content (text-center) for
//      consistent visual alignment in both LTR + RTL layouts.
//   4. Long masked descriptors now wrap gracefully (break-words +
//      min-w-0) — fixes the truncated-text layout issue.
//   5. Click on reference copies the reference (not the UUID) —
//      provides instant clipboard feedback with a toast.
//   6. Horizontal scroll wrapper for narrow viewports so the table
//      never breaks the layout.
//   7. Removed the duplicate "page H1" header — the parent tab bar
//      already shows "المدفوعات" — eliminates the 3x duplication.
// =====================================================

import { useState, useEffect, useCallback, useMemo } from 'react';
import { motion } from 'framer-motion';
import {
  Loader2, AlertCircle, RefreshCw, Play, XCircle, RotateCw, Inbox,
  ChevronLeft, ChevronRight, Search,
} from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SortableHead } from '@/components/ui/sortable-head';
import { sortRows, type SortDir } from '@/lib/ui/sort';
import { toast } from 'sonner';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import MascotLoader from '@/components/shared/mascot-loader';

const STATUS_COLOR: Record<string, string> = {
  pending: 'bg-slate-100 text-slate-700 dark:bg-slate-900/40 dark:text-slate-300',
  processing: 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
  completed: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-foreground',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  cancelled: 'bg-muted text-muted-foreground',
};

interface PayoutItem {
  id: string;
  teacher_id: string;
  payout_method_type: string;
  payout_method_display_label: string;
  payout_method_masked: string;
  amount: string;
  currency: string;
  status: string;
  internal_reference: string;
  provider_reference: string | null;
  /** Settlement transfer fee (bank/wallet), separate from the payment gateway fee. */
  transfer_fee?: string | null;
  fee_bearer?: 'platform' | 'teacher' | null;
  transfer_reference?: string | null;
  failure_reason: string | null;
  initiated_at: string;
  executed_at: string | null;
  created_at: string;
  updated_at: string;
  ledger_entry_count: number;
  // v112: optional teacher name enrichment (the API may return it)
  teacher_name?: string;
}

export default function AdminPayoutsSection() {
  const { t, direction } = useTranslations();
  const STATUS_LABELS: Record<string, string> = {
    pending: t('adminPayouts.status.pending'),
    processing: t('adminPayouts.status.processing'),
    completed: t('adminPayouts.status.completed'),
    failed: t('adminPayouts.status.failed'),
    cancelled: t('adminPayouts.status.cancelled'),
  };
  const isRTL = direction === 'rtl';
  const [payouts, setPayouts] = useState<PayoutItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [statusFilter, setStatusFilter] = useState('all');
  // v112: inline search field (filters the already-loaded list)
  const [searchQuery, setSearchQuery] = useState('');
  const { confirmDialog, confirm } = useConfirmDialog();

  const fetchPayouts = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('page_size', '25');
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const res = await fetch(`/api/admin/payouts?${params}`, { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed');
      setPayouts(json.data ?? []);
      setTotalPages(json.pagination?.total_pages ?? 0);
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed'); }
    finally { setLoading(false); }
  }, [page, statusFilter]);

  useEffect(() => { fetchPayouts(); }, [fetchPayouts]);

  const executePayout = async (id: string) => {
    try {
      const res = await fetch(`/api/admin/payouts/${id}/execute`, { method: 'POST', headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || t('adminPayouts.executeFailed')); return; }
      toast.success(t('adminPayouts.executeSuccess'));
      await fetchPayouts();
    } catch { toast.error(t('adminPayouts.unexpected')); }
  };

  const cancelPayout = async (id: string) => {
    const ok = await confirm({ title: t('adminPayouts.cancelConfirmTitle'), description: t('adminPayouts.cancelConfirmDesc'), confirmLabel: t('common.cancel'), cancelLabel: t('common.back'), variant: 'destructive' });
  if (!ok) return;
    try {
      const res = await fetch(`/api/admin/payouts/${id}/cancel`, { method: 'POST', headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || t('adminPayouts.cancelFailed')); return; }
      toast.success(t('adminPayouts.cancelSuccess'));
      await fetchPayouts();
    } catch { toast.error(t('adminPayouts.unexpected')); }
  };

  // Ask the payment provider for the real status of an in-flight transfer.
  const syncPayout = async (id: string) => {
    try {
      const res = await fetch(`/api/admin/payouts/${id}/sync`, { method: 'POST', headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || t('adminPayouts.unexpected')); return; }
      if (json.note === 'not_found_at_provider') {
        toast.warning(isRTL ? 'Paymob لا يعرض هذا التحويل بعد. تحقق من لوحة Paymob قبل أي إجراء.' : 'Paymob does not show this transfer yet. Check the Paymob dashboard before doing anything.');
      } else if (json.status === 'completed') {
        toast.success(isRTL ? 'تم التحويل' : 'Transfer completed');
      } else if (json.status === 'failed') {
        toast.error(isRTL ? 'فشل التحويل عند Paymob' : 'Transfer failed at Paymob');
      } else {
        toast.info(isRTL ? 'لا يزال قيد المعالجة' : 'Still processing');
      }
      await fetchPayouts();
    } catch { toast.error(t('adminPayouts.unexpected')); }
  };

  const retryPayout = async (id: string) => {
    try {
      const res = await fetch(`/api/admin/payouts/${id}/retry`, { method: 'POST', headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || t('adminPayouts.retryFailed')); return; }
      toast.success(t('adminPayouts.retrySuccess'));
      await fetchPayouts();
    } catch { toast.error(t('adminPayouts.unexpected')); }
  };

  // v112: client-side search filter — matches reference (provider OR
  // internal), masked method, method type, amount, status label, OR
  // teacher name (if present in the API response).
  const filteredPayouts = useMemo<PayoutItem[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return payouts;
    return payouts.filter((p) => {
      const providerRef = (p.provider_reference ?? '').toLowerCase();
      const internalRef = (p.internal_reference ?? '').toLowerCase();
      const masked = (p.payout_method_masked ?? '').toLowerCase();
      const methodType = (p.payout_method_type ?? '').toLowerCase();
      const amount = (p.amount ?? '').toLowerCase();
      const status = (STATUS_LABELS[p.status] ?? p.status ?? '').toLowerCase();
      const teacherName = (p.teacher_name ?? '').toLowerCase();
      return (
        providerRef.includes(q) ||
        internalRef.includes(q) ||
        masked.includes(q) ||
        methodType.includes(q) ||
        amount.includes(q) ||
        status.includes(q) ||
        teacherName.includes(q)
      );
    });
  }, [payouts, searchQuery]);

  // v113: sorting runs on the rows this page already holds. The list is
  // paginated on the server (25 per page), so the order changes inside the
  // page; the page number, the search filter and the counters stay as they are.
  const [sortKey, setSortKey] = useState<'date' | 'amount' | 'reference' | 'teacher'>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const sortedPayouts = useMemo(() => sortRows(filteredPayouts, {
    dir: sortDir,
    get: (p) => (sortKey === 'date'
      ? new Date(p.created_at).getTime()
      : sortKey === 'amount'
        ? Number(p.amount ?? 0)
        : sortKey === 'teacher'
          ? (p.teacher_name || '')
          : (p.provider_reference || p.internal_reference || '')),
  }), [filteredPayouts, sortKey, sortDir]);

  const onSort = (key: 'date' | 'amount' | 'reference' | 'teacher', next: SortDir) => {
    if (sortKey === key) setSortDir(next);
    else { setSortKey(key); setSortDir(next); }
  };

  // v112: format date + time (was date-only before)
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

  const copyRef = (text: string) => {
    try {
      navigator.clipboard?.writeText(text);
      toast.success(t('adminPayouts.refCopied'));
    } catch { /* ignore */ }
  };

  if (loading && payouts.length === 0) {
    return (
      <div className="flex flex-col items-center py-20 gap-3" dir={direction}>
        <MascotLoader kind="ai" size={96} />
        <p className="text-sm text-muted-foreground">{t('adminPayouts.loading')}</p>
      </div>
    );
  }
  if (error && payouts.length === 0) {
    return (
      <div className="flex flex-col items-center py-20 gap-4" dir={direction}>
        <AlertCircle className="h-6 w-6 text-red-600 dark:text-rose-300" />
        <p className="font-semibold">{t('adminPayouts.loadFailed')}</p>
        <Button onClick={fetchPayouts} variant="outline" size="sm">
          <RefreshCw className="h-4 w-4 me-2" />
          {t('common.retry') || 'إعادة'}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6" dir={direction}>
      {/* v112: removed the page H1 — the parent tab bar already shows
          "المدفوعات" — eliminates the duplicate label. */}

      {/* v113: removed PaymentCodeSearchBox (SUB-XXXXXXXX search) —
          unified search is now inline in the payouts table header. */}

      <Card>
        <CardHeader className="pb-3">
          {/* v112: header with title + count badge + status filter + search */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <CardTitle className="text-base flex items-center gap-2">
                {isRTL ? 'قائمة المدفوعات' : 'Payouts'}
                {' '}
                {/* v112: filtered/total count badge */}
                <Badge
                  variant="secondary"
                  className="bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground"
                >
                  {filteredPayouts.length} / {payouts.length}
                </Badge>
              </CardTitle>
              <Select
                value={statusFilter}
                onValueChange={(v) => { setStatusFilter(v); setPage(1); }}
              >
                <SelectTrigger className="w-40 h-8">
                  <SelectValue placeholder={isRTL ? 'الكل' : 'All'} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{isRTL ? 'الكل' : 'All'}</SelectItem>
                  {['pending', 'processing', 'completed', 'failed', 'cancelled'].map(s => (
                    <SelectItem key={s} value={s}>{STATUS_LABELS[s] ?? s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* v112: inline search field — searches by reference, masked
                method, method type, amount, status, OR teacher name. */}
            <div className="relative max-w-md">
              <Search className="absolute top-1/2 -translate-y-1/2 start-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('adminPayouts.searchPlaceholder')}
                className="h-9 ps-8"
                aria-label={t('adminPayouts.searchLabel')}
              />
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {filteredPayouts.length === 0 ? (
            <div className="flex flex-col items-center py-16 gap-3 text-center">
              <Inbox className="h-8 w-8 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                {searchQuery
                  ? (isRTL ? 'لا توجد نتائج مطابقة للبحث' : 'No matching payouts')
                  : (isRTL ? 'لا توجد مدفوعات' : 'No payouts')}
              </p>
              {searchQuery && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  onClick={() => setSearchQuery('')}
                >
                  {isRTL ? 'مسح البحث' : 'Clear search'}
                </Button>
              )}
            </div>
          ) : (
            <>
              {/* v112: horizontal scroll wrapper so the table never breaks
                  on narrow viewports. min-w-[760px] ensures columns have
                  enough space + prevents truncation. */}
              <div className="overflow-x-auto">
                <Table className="min-w-[760px]">
                  <TableHeader>
                    <TableRow>
                      {/* v112: all column headers centered for visual
                          consistency in both LTR + RTL layouts. */}
                      <SortableHead label={isRTL ? 'التاريخ' : 'Date'} active={sortKey === 'date'} dir={sortDir} onSort={(d) => onSort('date', d)} align="center" className="text-center w-[150px] sm:w-[170px]" />
                      <SortableHead label={isRTL ? 'المرجع' : 'Reference'} active={sortKey === 'reference'} dir={sortDir} onSort={(d) => onSort('reference', d)} align="center" className="text-center w-[140px] sm:w-[170px]" />
                      <SortableHead label={isRTL ? 'المدرس' : 'Teacher'} active={sortKey === 'teacher'} dir={sortDir} onSort={(d) => onSort('teacher', d)} align="center" className="text-center w-[120px] sm:w-[140px]" />
                      <TableHead className="text-center">{isRTL ? 'الوسيلة' : 'Method'}</TableHead>
                      <SortableHead label={isRTL ? 'المبلغ' : 'Amount'} active={sortKey === 'amount'} dir={sortDir} onSort={(d) => onSort('amount', d)} align="center" className="text-center w-[120px] sm:w-[140px]" />
                      <TableHead className="text-center w-[100px]">{isRTL ? 'الحالة' : 'Status'}</TableHead>
                      <TableHead className="text-center w-[140px]">{isRTL ? 'إجراءات' : 'Actions'}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedPayouts.map((p) => (
                      <TableRow key={p.id}>
                        {/* v112: date+time cell — centered, LTR for stable date format */}
                        <TableCell className="text-center text-xs text-muted-foreground whitespace-nowrap" dir="ltr">
                          {formatDateTime(p.created_at)}
                        </TableCell>
                        {/* v112: reference cell — clickable (copies reference, not UUID) */}
                        <TableCell className="text-center">
                          {/* Provider reference only; our generated code is the settlement number. */}
                          {p.provider_reference ? (
                            <button
                              type="button"
                              onClick={() => copyRef(p.provider_reference!)}
                              className="font-mono text-xs text-sky-700 dark:text-foreground hover:underline text-center break-all inline-block max-w-full"
                              title={p.provider_reference}
                              dir="ltr"
                            >
                              {p.provider_reference}
                            </button>
                          ) : (
                            <span className="text-xs text-muted-foreground">—</span>
                          )}
                          <p className="mt-0.5 text-[10px] text-muted-foreground">
                            {isRTL ? 'رقم التسوية' : 'Settlement no.'} <span className="font-mono" dir="ltr">{p.internal_reference}</span>
                          </p>
                        </TableCell>
                        {/* teacher name (when available) OR teacher_id short */}
                        <TableCell className="text-center text-xs">
                          {p.teacher_name || (isRTL ? '—' : '—')}
                        </TableCell>
                        {/* v112: method cell — wraps gracefully with min-w-0 +
                            break-words so long masked strings don't break layout */}
                        <TableCell className="text-center min-w-0">
                          <div className="flex flex-col gap-0.5 min-w-0 items-center">
                            <span className="text-xs font-medium text-foreground break-words">
                              {p.payout_method_type}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground break-all" dir="ltr">
                              {p.payout_method_masked}
                            </span>
                          </div>
                        </TableCell>
                        {/* v112: amount — centered, LTR for stable numeric format */}
                        <TableCell className="text-center font-semibold whitespace-nowrap" dir="ltr">
                          <div className="flex flex-col items-center leading-tight">
                            <span>
                              {Number(p.amount).toFixed(2)}
                              <span className="text-[10px] text-muted-foreground ms-1">{p.currency}</span>
                            </span>
                            {Number(p.transfer_fee ?? 0) > 0 && (
                              <span className="text-[10px] font-normal text-muted-foreground">
                                {isRTL ? 'رسوم تحويل التسوية' : 'Transfer fee'} {Number(p.transfer_fee).toFixed(2)}
                                {' · '}
                                {p.fee_bearer === 'teacher'
                                  ? (isRTL ? 'على المعلم' : 'teacher')
                                  : (isRTL ? 'على المنصة' : 'platform')}
                              </span>
                            )}
                            {p.transfer_reference && (
                              <span className="font-mono text-[10px] font-normal text-muted-foreground break-all" dir="ltr">
                                {p.transfer_reference}
                              </span>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="secondary" className={`whitespace-nowrap ${STATUS_COLOR[p.status] ?? ''}`}>
                            {STATUS_LABELS[p.status] ?? p.status}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-1 justify-center">
                            {p.status === 'pending' && (
                              <Button
                                onClick={() => executePayout(p.id)}
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs"
                                title={isRTL ? 'تنفيذ الدفعة' : 'Execute payout'}
                              >
                                <Play className="h-3 w-3" />
                                {isRTL ? 'تنفيذ' : 'Execute'}
                              </Button>
                            )}
                            {p.status === 'pending' && (
                              <Button
                                onClick={() => cancelPayout(p.id)}
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-rose-600 dark:text-rose-300"
                                title={isRTL ? 'إلغاء الدفعة' : 'Cancel payout'}
                              >
                                <XCircle className="h-3 w-3" />
                                {isRTL ? 'إلغاء' : 'Cancel'}
                              </Button>
                            )}
                            {p.status === 'processing' && (
                              <Button
                                onClick={() => syncPayout(p.id)}
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-sky-600 dark:text-foreground"
                                title={isRTL ? 'تحديث الحالة من Paymob' : 'Refresh status from Paymob'}
                              >
                                <RotateCw className="h-3 w-3" />
                                {isRTL ? 'تحديث الحالة' : 'Refresh'}
                              </Button>
                            )}
                            {p.status === 'failed' && (
                              <Button
                                onClick={() => retryPayout(p.id)}
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-amber-600 dark:text-foreground"
                                title={isRTL ? 'إعادة المحاولة' : 'Retry'}
                              >
                                <RotateCw className="h-3 w-3" />
                                {isRTL ? 'إعادة' : 'Retry'}
                              </Button>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {/* v112: pagination footer — clearer layout + showing-X-of-Y */}
              <div className="flex items-center justify-between p-3 border-t gap-2 flex-wrap">
                <Button
                  onClick={() => setPage(Math.max(1, page - 1))}
                  disabled={page <= 1}
                  variant="outline"
                  size="sm"
                  className="h-8"
                >
                  {isRTL ? <ChevronRight /> : <ChevronLeft />}
                  <span className="hidden sm:inline ms-1">{t('common.previous') || 'السابق'}</span>
                </Button>
                <span className="text-xs text-muted-foreground" dir="ltr">
                  {t('common.page') || 'صفحة'} {page} {t('common.of') || 'من'} {Math.max(1, totalPages)}
                </span>
                <Button
                  onClick={() => setPage(Math.min(totalPages, page + 1))}
                  disabled={page >= totalPages}
                  variant="outline"
                  size="sm"
                  className="h-8"
                >
                  <span className="hidden sm:inline me-1">{t('common.next') || 'التالي'}</span>
                  {isRTL ? <ChevronLeft /> : <ChevronRight />}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  );
}