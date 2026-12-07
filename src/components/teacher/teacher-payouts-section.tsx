'use client';

// =====================================================
// TeacherPayoutsSection — v112 reorganized layout
// =====================================================
// Fixes the layout issues from the v111 version:
//   1. "الوصف" column had truncated text (long masked
//      descriptors like "4624 ---- ••• instapay • بر") that
//      didn't wrap, broke the row layout, and overlapped with
//      the "المبلغ" column.
//   2. Header duplication — the nav tab "سجل المدفوعات" + the
//      page H1 "سجل المدفوعات" + the card title "قائمة
//      المدفوعات" = 3 occurrences of the same label in <200px.
//   3. No alignment for amounts + dates (centered vs end-justified).
//
// v112 fixes:
//   - Removed the page-level H1 (the tab bar already provides context).
//   - Removed the inner CardTitle "قائمة المدفوعات" — replaced with
//     a status filter + total count badge.
//   - The "الوسيلة" column now wraps gracefully with `break-words`
//     + uses smaller font, and the masked portion is monospace.
//   - Added `min-w-0` to the wrapper so flex children can shrink.
//   - Amounts right-aligned (`text-end`) for visual scanning.
//   - Long table content gets horizontal scroll on small screens.
// =====================================================

import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Wallet, Loader2, AlertCircle, RefreshCw, Inbox,
  ChevronLeft, ChevronRight, Search,
} from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SortableHead } from '@/components/ui/sortable-head';
import { sortRows, type SortDir } from '@/lib/ui/sort';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { useReceiptViewer } from '@/components/shared/receipt-viewer';
import MascotLoader from '@/components/shared/mascot-loader';

const STATUS_COLOR: Record<string, string> = {
  pending: 'bg-slate-100 text-slate-700 dark:bg-slate-900/40 dark:text-slate-300',
  processing: 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
  completed: 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground',
  failed: 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300',
  cancelled: 'bg-muted text-muted-foreground',
};

const STATUS_KEYS: Record<string, string> = {
  pending: 'teacherPayouts.statusPending',
  processing: 'teacherPayouts.statusProcessing',
  completed: 'teacherPayouts.statusCompleted',
  failed: 'teacherPayouts.statusFailed',
  cancelled: 'teacherPayouts.statusCancelled',
};

interface PayoutItem {
  id: string;
  refund_deduction?: string;
  payout_method_type: string;
  payout_method_display_label: string;
  payout_method_masked: string;
  amount: string;
  currency: string;
  status: string;
  internal_reference: string;
  provider_reference: string | null;
  failure_reason: string | null;
  initiated_at: string;
  executed_at: string | null;
  created_at: string;
  updated_at: string;
  ledger_entry_count: number;
}

export default function TeacherPayoutsSection() {
  const { t, direction } = useTranslations();
  const isRTL = direction === 'rtl';
  const { open: openReceipt, viewer: receiptViewer } = useReceiptViewer();
  const [payouts, setPayouts] = useState<PayoutItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [statusFilter, setStatusFilter] = useState('all');
  // v112: search field for the payouts list
  const [searchQuery, setSearchQuery] = useState('');
  // Settlement details dialog: opened by clicking a row.
  const [selected, setSelected] = useState<PayoutItem | null>(null);

  const fetchPayouts = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page)); params.set('page_size', '25');
      if (statusFilter !== 'all') params.set('status', statusFilter);
      const res = await fetch(`/api/teacher/payouts?${params}`, { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) throw new Error(json.error || 'Failed');
      setPayouts(json.data ?? []);
      setTotalPages(json.pagination?.total_pages ?? 0);
    } catch (e) { setError(e instanceof Error ? e.message : 'Failed'); }
    finally { setLoading(false); }
  }, [page, statusFilter]);

  useEffect(() => { fetchPayouts(); }, [fetchPayouts]);

  // v112: client-side search filter on the loaded payouts
  const filteredPayouts = (() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return payouts;
    return payouts.filter((p) => {
      const ref = (p.provider_reference || p.internal_reference || '').toLowerCase();
      const method = (p.payout_method_type || '').toLowerCase();
      const masked = (p.payout_method_masked || '').toLowerCase();
      const label = (p.payout_method_display_label || '').toLowerCase();
      const amount = (p.amount || '').toLowerCase();
      const status = ((STATUS_KEYS[p.status] ? t(STATUS_KEYS[p.status]) : '') || p.status || '').toLowerCase();
      return (
        ref.includes(q) ||
        method.includes(q) ||
        masked.includes(q) ||
        label.includes(q) ||
        amount.includes(q) ||
        status.includes(q)
      );
    });
  })();

  // v113: the table sorts on what is loaded. Pagination and search stay as they
  // are: the order changes, the page does not.
  const [sortKey, setSortKey] = useState<'date' | 'amount' | 'reference'>('date');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const sortedPayouts = useMemo(() => sortRows(filteredPayouts, {
    dir: sortDir,
    get: (p) => (sortKey === 'date'
      ? new Date(p.created_at).getTime()
      : sortKey === 'amount'
        ? Number(p.amount ?? 0)
        : (p.provider_reference || p.internal_reference || '')),
  }), [filteredPayouts, sortKey, sortDir]);

  const onSort = (key: 'date' | 'amount' | 'reference', next: SortDir) => {
    if (sortKey === key) setSortDir(next);
    else { setSortKey(key); setSortDir(next); }
  };

  // v112: format the date + time (was date-only before)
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

  // v112: copy reference to clipboard (clickable reference cell)
  const copyRef = (text: string) => {
    try {
      navigator.clipboard?.writeText(text);
      toast.success(t('teacherPayouts.refCopied'));
    } catch { /* ignore */ }
  };

  if (loading && payouts.length === 0) {
    return (
      <div className="flex flex-col items-center py-20 gap-3" dir={direction}>
        <MascotLoader kind="ai" size={96} />
        <p className="text-sm text-muted-foreground">{t('financial.loading') || 'جاري التحميل...'}</p>
      </div>
    );
  }
  if (error && payouts.length === 0) {
    return (
      <div className="flex flex-col items-center py-20 gap-4" dir={direction}>
        <AlertCircle className="h-6 w-6 text-red-600 dark:text-rose-300" />
        <Button onClick={fetchPayouts} variant="outline" size="sm">
          <RefreshCw className="h-4 w-4 me-2" />
          {t('common.retry') || 'إعادة'}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4" dir={direction}>
      {/* v112: removed the page H1 — the tab bar above ("سجل المدفوعات")
          already provides context. No header duplication. */}

      <Card>
        <CardHeader className="pb-3">
          {/* v112: header layout — status filter + search + total count badge */}
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h2 className="text-base font-semibold text-foreground">
                {t('financial.tabs.payouts') || 'سجل المدفوعات'}
                {' '}
                {/* v112: total count badge in the header */}
                <Badge
                  variant="secondary"
                  className="ms-2 bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground"
                >
                  {filteredPayouts.length} {isRTL ? 'عملية' : 'payouts'}
                </Badge>
              </h2>
              <Select
                value={statusFilter}
                onValueChange={(v) => { setStatusFilter(v); setPage(1); }}
              >
                <SelectTrigger className="w-40 h-8">
                  <SelectValue placeholder={t('financial.filters.allStatuses') || 'الكل'} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('financial.filters.allStatuses') || 'الكل'}</SelectItem>
                  {['pending', 'processing', 'completed', 'failed', 'cancelled'].map(s => (
                    <SelectItem key={s} value={s}>{(STATUS_KEYS[s] ? t(STATUS_KEYS[s]) : '') || s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* v112: search field */}
            <div className="relative max-w-md">
              <Search className="absolute top-1/2 -translate-y-1/2 start-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isRTL
                  ? 'ابحث بالمرجع أو الوسيلة أو المبلغ...'
                  : 'Search by reference, method, or amount...'}
                className="h-9 ps-8"
                aria-label={isRTL ? 'بحث' : 'Search'}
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
                  : (isRTL ? 'لا توجد مدفوعات بعد' : 'No payouts yet')}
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
              {/* v112: horizontal scroll wrapper for narrow screens
                  so the description column never breaks the layout.
                  min-w-[680px] ensures stable column widths. */}
              <div className="overflow-x-auto">
                <Table className="min-w-[680px]">
                  <TableHeader>
                    {/* v112: all column headers centered for consistent
                        visual alignment in both LTR + RTL layouts. */}
                    <TableRow>
                      <SortableHead label={isRTL ? 'التاريخ' : 'Date'} active={sortKey === 'date'} dir={sortDir} onSort={(d) => onSort('date', d)} align="center" className="text-center w-[140px] sm:w-[170px]" />
                      <SortableHead label={isRTL ? 'المرجع' : 'Reference'} active={sortKey === 'reference'} dir={sortDir} onSort={(d) => onSort('reference', d)} align="center" className="text-center w-[120px] sm:w-[160px]" />
                      <TableHead className="text-center">{isRTL ? 'الوسيلة' : 'Method'}</TableHead>
                      <SortableHead label={isRTL ? 'المبلغ' : 'Amount'} active={sortKey === 'amount'} dir={sortDir} onSort={(d) => onSort('amount', d)} align="center" className="text-center w-[110px] sm:w-[130px]" />
                      <TableHead className="text-center w-[90px] sm:w-[100px]">{isRTL ? 'الحالة' : 'Status'}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sortedPayouts.map((p) => (
                      <TableRow key={p.id} className="cursor-pointer" onClick={() => setSelected(p)}>
                        {/* v112: date + time cell — centered, LTR for stable date format */}
                        <TableCell className="whitespace-nowrap text-xs text-muted-foreground text-center" dir="ltr">
                          {formatDateTime(p.created_at)}
                        </TableCell>
                        <TableCell className="text-center">
                          {/* The reference column carries the provider's own reference only.
                              Our generated code is the settlement number, and it sits below. */}
                          {p.provider_reference ? (
                            <button
                              type="button"
                              onClick={(e) => { e.stopPropagation(); copyRef(p.provider_reference!); }}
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
                        {/* v112: method cell — wraps gracefully with
                            min-w-0 + break-words so long masked strings
                            don't break the layout. Centered for visual
                            consistency in LTR + RTL. */}
                        <TableCell className="text-center min-w-0">
                          <div className="flex flex-col gap-0.5 min-w-0 items-center">
                            <span className="text-xs font-medium text-foreground break-words">
                              {p.payout_method_display_label || p.payout_method_type}
                            </span>
                            <span className="font-mono text-[10px] text-muted-foreground break-all" dir="ltr">
                              {p.payout_method_masked}
                            </span>
                          </div>
                        </TableCell>
                        {/* v112: amount — centered, LTR for stable numeric format */}
                        <TableCell className="text-center font-semibold whitespace-nowrap" dir="ltr">
                          {Number(p.amount).toFixed(2)}
                          <span className="text-[10px] text-muted-foreground ms-1">{p.currency}</span>
                          {Number(p.refund_deduction ?? 0) > 0 && (
                            <div className="text-[10px] font-normal text-muted-foreground">
                              {isRTL ? 'مستردات' : 'Refunds'} -{Number(p.refund_deduction).toFixed(2)} · {isRTL ? 'الصافي' : 'Net'} {(Number(p.amount) - Number(p.refund_deduction)).toFixed(2)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge variant="secondary" className={`whitespace-nowrap ${STATUS_COLOR[p.status] ?? ''}`}>
                            {(STATUS_KEYS[p.status] ? t(STATUS_KEYS[p.status]) : '') || p.status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* v112: pagination footer — clearer alignment + showing-X-of-Y */}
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
      <Dialog open={!!selected} onOpenChange={(o) => { if (!o) setSelected(null); }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto p-5" dir={direction}>
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>{isRTL ? 'تفاصيل التسوية' : 'Settlement details'}</DialogTitle>
                <DialogDescription className="font-mono text-xs break-all" dir="ltr">
                  {selected.provider_reference || selected.internal_reference}
                </DialogDescription>
                <p className="text-[11px] text-muted-foreground">
                  {selected.provider_reference
                    ? (isRTL ? 'الرقم أعلاه هو مرجع مزوّد الدفع. رقم التسوية الداخلي بالأسفل.' : 'The number above is the provider reference. The internal settlement number is below.')
                    : (isRTL ? 'لا يوجد مرجع من مزوّد الدفع لهذه التسوية. الرقم أعلاه هو رقم التسوية الداخلي.' : 'This settlement has no provider reference. The number above is the internal settlement number.')}
                </p>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-x-3 gap-y-4 text-sm">
                <div><p className="text-xs text-muted-foreground">{isRTL ? 'المبلغ' : 'Amount'}</p><p className="font-semibold" dir="ltr">{Number(selected.amount).toFixed(2)} {selected.currency}</p></div>
                {Number(selected.refund_deduction ?? 0) > 0 && (
                  <>
                    <div><p className="text-xs text-muted-foreground">{isRTL ? 'خصم مستردات' : 'Refund deduction'}</p><p className="font-semibold" dir="ltr">-{Number(selected.refund_deduction).toFixed(2)} {selected.currency}</p></div>
                    <div><p className="text-xs text-muted-foreground">{isRTL ? 'الصافي المحوَّل' : 'Net transferred'}</p><p className="font-semibold" dir="ltr">{(Number(selected.amount) - Number(selected.refund_deduction)).toFixed(2)} {selected.currency}</p></div>
                  </>
                )}
                <div><p className="text-xs text-muted-foreground">{isRTL ? 'الحالة' : 'Status'}</p>
                  <Badge variant="secondary" className={STATUS_COLOR[selected.status] ?? ''}>{(STATUS_KEYS[selected.status] ? t(STATUS_KEYS[selected.status]) : '') || selected.status}</Badge></div>
                <div><p className="text-xs text-muted-foreground">{isRTL ? 'التاريخ' : 'Date'}</p><p className="text-xs" dir="ltr">{formatDateTime(selected.created_at)}</p></div>
                <div><p className="text-xs text-muted-foreground">{isRTL ? 'تاريخ التنفيذ' : 'Executed at'}</p><p className="text-xs" dir="ltr">{selected.executed_at ? formatDateTime(selected.executed_at) : '—'}</p></div>
                <div className="col-span-2"><p className="text-xs text-muted-foreground">{isRTL ? 'الوسيلة' : 'Method'}</p>
                  <p className="text-xs break-words">{selected.payout_method_display_label || selected.payout_method_type}</p>
                  {selected.payout_method_masked && <p className="font-mono text-[10px] text-muted-foreground break-all" dir="ltr">{selected.payout_method_masked}</p>}</div>
                <div className="col-span-2"><p className="text-xs text-muted-foreground">{isRTL ? 'رقم التسوية' : 'Settlement no.'}</p><p className="font-mono text-xs break-all" dir="ltr">{selected.internal_reference}</p></div>
                {selected.provider_reference && <div className="col-span-2"><p className="text-xs text-muted-foreground">{isRTL ? 'مرجع المزوّد' : 'Provider reference'}</p><p className="font-mono text-xs break-all" dir="ltr">{selected.provider_reference}</p></div>}
                {selected.failure_reason && <div className="col-span-2"><p className="text-xs text-muted-foreground">{isRTL ? 'سبب الفشل' : 'Failure reason'}</p><p className="text-xs text-red-600 dark:text-rose-300">{selected.failure_reason}</p></div>}
              </div>
              {selected.status === 'completed' && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2 gap-1.5"
                  onClick={async () => {
                    await openReceipt(`/api/teacher/payouts/${selected.id}/receipt`, isRTL ? 'ar' : 'en');
                  }}
                >
                  {isRTL ? 'عرض / تنزيل الإيصال' : 'View / download receipt'}
                </Button>
              )}
            </>
          )}
        </DialogContent>
      </Dialog>
      {receiptViewer}
    </div>
  );
}
