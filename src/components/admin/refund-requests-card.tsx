'use client';

/**
 * Open student refund requests, shown as full purchase cards so a reviewer can
 * decide without opening anything else: the gateway transaction number the
 * student reads off their receipt, the order reference, course and student
 * codes, the amount and how it was paid, the payment and activation dates, the
 * plan length and the student's own reason.
 *
 * Approving records the decision only. It then opens the refund confirmation
 * screen with this purchase already filled in, where one click runs the same
 * refund the ledger screen runs (Paymob, or manual bookkeeping), closes the
 * request as refunded and tells the student.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Inbox, Loader2, RefreshCw, Search } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';

interface RefundRequestRow {
  id: string;
  order_id: string;
  student_name: string | null;
  student_code: string | null;
  subject_name: string | null;
  subject_code: string | null;
  amount: number | null;
  currency: string | null;
  payment_method: string | null;
  order_ref: string | null;
  order_status: string | null;
  order_created_at: string | null;
  paid_at: string | null;
  activated_at: string | null;
  plan_days: number | null;
  tx_code: string | null;
  ledger_id?: string | null;
  reason: string | null;
  status: string;
  execution_status?: string | null;
  execution_error?: string | null;
  created_at: string;
}

const LABELS = {
  ar: {
    tx: 'رقم عملية الدفع',
    order: 'رقم الطلب',
    course: 'كود المقرر',
    student: 'كود الطالب',
    amount: 'المبلغ',
    method: 'طريقة الدفع',
    paidAt: 'تاريخ الدفع',
    activatedAt: 'تاريخ التفعيل',
    plan: 'مدة الاشتراك',
    status: 'حالة الطلب',
    reason: 'سبب الطلب',
    requestedAt: 'تاريخ الطلب',
    days: 'يوم',
    search: 'بحث برقم عملية الدفع أو كود المقرر أو رقم الطلب أو اسم/كود الطالب',
    none: '—',
    noResults: 'لا توجد طلبات مطابقة للبحث',
    confirmTitle: 'تأكيد الاسترداد',
    confirmDesc: 'تم تسجيل الموافقة. الضغط على «تنفيذ الاسترداد» يُرجع المبلغ للطالب بنفس منطق السجل المالي، ثم يُغلق الطلب ويُبلَّغ الطالب.',
    approvedNote: 'تمت الموافقة على الطلب',
    manualLabel: 'تسجيل الاسترداد يدويًا (بدون بوابة الدفع)',
    manualHint: 'استخدمه فقط لو العملية ليس لها عملية دفع مسجّلة على البوابة.',
    reasonLabel: 'سبب الاسترداد (اختياري)',
    reasonPlaceholder: 'مثال: موافقة على طلب الطالب',
    execute: 'تنفيذ الاسترداد',
    stApprovedFailed: 'تمت الموافقة — تعذّر تنفيذ الاسترداد',
    stApprovedAwaiting: 'تمت الموافقة — بانتظار تنفيذ الاسترداد',
    executionError: 'سبب التعذّر',
    executing: 'جارٍ التنفيذ…',
    close: 'إغلاق',
    done: 'تم استرداد المبلغ وإغلاق الطلب',
    fail: 'تعذّر تنفيذ الاسترداد',
    stPending: 'قيد المراجعة',
    stApproved: 'تمت الموافقة',
    stRejected: 'مرفوض',
    stRefunded: 'تم الاسترداد',
  },
  en: {
    tx: 'Payment transaction',
    order: 'Order number',
    course: 'Course code',
    student: 'Student code',
    amount: 'Amount',
    method: 'Payment method',
    paidAt: 'Paid at',
    activatedAt: 'Activated at',
    plan: 'Plan length',
    status: 'Status',
    reason: 'Reason',
    requestedAt: 'Requested at',
    days: 'days',
    search: 'Search by payment transaction, course code, order number, student name or code',
    none: '—',
    noResults: 'No requests match this search',
    confirmTitle: 'Confirm the refund',
    confirmDesc: 'The approval is recorded. Pressing "Execute refund" returns the money the same way the ledger screen does, closes the request and tells the student.',
    approvedNote: 'Request approved',
    manualLabel: 'Book the refund manually (no gateway)',
    manualHint: 'Use this only when the purchase has no gateway transaction.',
    reasonLabel: 'Refund reason (optional)',
    reasonPlaceholder: 'e.g. student request approved',
    execute: 'Execute refund',
    stApprovedFailed: 'Approved — refund refused',
    stApprovedAwaiting: 'Approved — refund not executed yet',
    executionError: 'Refusal',
    executing: 'Executing…',
    close: 'Close',
    done: 'Refunded and the request is closed',
    fail: 'The refund could not be executed',
    stPending: 'Under review',
    stApproved: 'Approved',
    stRejected: 'Rejected',
    stRefunded: 'Refunded',
  },
};

/** One label/value pair of the purchase summary. Declared at module scope so it is not re-created on every render. */
const Field = ({ label, value, mono }: { label: string; value: string; mono?: boolean }) => (
  <div className="min-w-0">
    <p className="text-[11px] text-muted-foreground">{label}</p>
    <p className={`text-sm font-medium text-foreground break-words ${mono ? 'font-mono tabular-nums' : ''}`} dir={mono ? 'ltr' : undefined}>
      {value}
    </p>
  </div>
);

export default function RefundRequestsCard({ role = 'admin' }: { role?: 'admin' | 'teacher' }) {
  const { t, locale } = useTranslations();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [rows, setRows] = useState<RefundRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // The request whose approval just landed — the refund confirmation screen.
  const [refundTarget, setRefundTarget] = useState<RefundRequestRow | null>(null);
  const [refundManual, setRefundManual] = useState(false);
  const [refundReason, setRefundReason] = useState('');
  const [refundBusy, setRefundBusy] = useState(false);

  const L = locale === 'ar' ? LABELS.ar : LABELS.en;
  const dateFmt = (iso: string | null) => {
    if (!iso) return L.none;
    return new Date(iso).toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  };
  const money = (n: number | null, cur: string | null) =>
    n === null ? L.none : `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur ?? ''}`.trim();

  /** The request status in the app's own words, never the raw DB value. */
  const statusLabel = (status: string, executionStatus?: string | null): string =>
    status === 'approved'
      ? (executionStatus === 'failed' ? L.stApprovedFailed : L.stApprovedAwaiting)
      : status === 'rejected' ? L.stRejected
        : status === 'refunded' ? L.stRefunded
          : L.stPending;

  /** A short, readable order number: the reference when there is one, else the first block of the id. */
  const orderLabel = (row: RefundRequestRow): string => row.order_ref ?? `#${row.order_id.slice(0, 8)}`;

  /**
   * The purchase facts that are actually known. A field with no value is left
   * out rather than printed as a dash, so the card never looks half-filled.
   */
  const fieldsOf = (row: RefundRequestRow): Array<{ label: string; value: string; mono?: boolean }> => ([
    { label: L.tx, value: row.tx_code ?? '', mono: true },
    { label: L.order, value: orderLabel(row), mono: true },
    { label: L.course, value: row.subject_code ?? '', mono: true },
    { label: L.student, value: row.student_code ?? '', mono: true },
    { label: L.method, value: row.payment_method ?? '' },
    { label: L.plan, value: row.plan_days ? `${row.plan_days} ${L.days}` : '' },
    { label: L.paidAt, value: row.paid_at ? dateFmt(row.paid_at) : '' },
    { label: L.activatedAt, value: row.activated_at ? dateFmt(row.activated_at) : '' },
    { label: L.requestedAt, value: dateFmt(row.created_at) },
  ]).filter((f) => !!f.value);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch(role === 'teacher' ? '/api/teacher/refund-requests' : '/api/admin/refund-requests', { headers });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('common.unexpectedError'));
        return;
      }
      setRows((json.requests ?? []) as RefundRequestRow[]);
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setLoading(false);
    }
  }, [t, role]);

  useEffect(() => { load(); }, [load]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      [r.tx_code, r.order_ref, r.order_id, r.subject_code, r.student_code, r.student_name]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [rows, query]);

  const review = async (row: RefundRequestRow, action: 'approve' | 'reject') => {
    const ok = await confirm({
      title: action === 'approve' ? t('admin.refundRequestApprove') : t('admin.refundRequestReject'),
      description: `${row.student_name ?? ''} — ${row.subject_name ?? ''}`,
      confirmLabel: action === 'approve' ? t('admin.refundRequestApprove') : t('admin.refundRequestReject'),
      cancelLabel: t('common.cancel'),
      variant: action === 'reject' ? 'destructive' : 'default',
    });
    if (!ok) return;
    setBusyId(row.id);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch(`${role === 'teacher' ? '/api/teacher' : '/api/admin'}/refund-requests/${row.id}/review`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('common.unexpectedError'));
        return;
      }
      toast.success(action === 'approve' ? t('admin.refundRequestApproved') : t('admin.refundRequestRejected'));
      setRows((prev) => prev.filter((r) => r.id !== row.id));
      if (action === 'approve') {
        // Approving never moves money: hand straight over to the refund screen.
        setRefundManual(false);
        setRefundReason('');
        setRefundTarget(row);
      }
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setBusyId(null);
    }
  };

  const executeRefund = async () => {
    if (!refundTarget || refundBusy) return;
    setRefundBusy(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch(`${role === 'teacher' ? '/api/teacher' : '/api/admin'}/refund-requests/${refundTarget.id}/refund`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ manual: refundManual, reason: refundReason.trim() || undefined }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || L.fail);
        return;
      }
      toast.success(json?.refund?.message || L.done);
      setRefundTarget(null);
      await load();
    } catch {
      toast.error(L.fail);
    } finally {
      setRefundBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-sm font-semibold">
          <span className="flex items-center gap-2">
            <Inbox className="h-4 w-4 text-sky-700 dark:text-foreground" />
            {t('admin.refundRequestsTitle')}
            {rows.length > 0 && <Badge variant="secondary" className="text-[10px]">{rows.length}</Badge>}
          </span>
          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={load} title={t('common.refresh')}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </CardTitle>
        {rows.length > 0 && (
          <div className="relative mt-2">
            <Search className="absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground end-3" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={L.search}
              className="h-9 pe-9 text-xs"
            />
          </div>
        )}
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-6 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t('admin.refundRequestsEmpty')}</p>
        ) : visible.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{L.noResults}</p>
        ) : (
          <div className="space-y-3">
            {visible.map((row) => (
              <div key={row.id} className="rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-foreground break-words">
                      {row.student_name ?? L.none}
                      {row.student_code ? <span className="text-muted-foreground"> · {row.student_code}</span> : null}
                    </p>
                    <p className="text-xs text-muted-foreground break-words">
                      {row.subject_name ?? L.none}
                      {row.subject_code ? ` (${row.subject_code})` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {row.amount !== null && (
                      <span className="text-sm font-bold tabular-nums" dir="ltr">{money(row.amount, row.currency)}</span>
                    )}
                    <Badge variant={row.status === 'approved' && row.execution_status === 'failed' ? 'destructive' : 'secondary'} className="text-[10px]">
                      {statusLabel(row.status, row.execution_status)}
                    </Badge>
                    {row.status === 'approved' && row.execution_status === 'failed' && row.execution_error ? (
                      <p className="text-[10px] text-rose-600 dark:text-rose-300 mt-1" dir="auto">
                        {L.executionError}: {row.execution_error}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {fieldsOf(row).map((f) => (
                    <Field key={f.label} label={f.label} value={f.value} mono={f.mono} />
                  ))}
                </div>

                {row.reason ? (
                  <div className="mt-2 rounded-md bg-muted/50 p-2">
                    <p className="text-[11px] text-muted-foreground">{L.reason}</p>
                    <p className="text-xs text-foreground break-words">{row.reason}</p>
                  </div>
                ) : null}

                <div className="mt-3 flex items-center gap-1.5">
                  {row.status === 'approved' ? (
                    // Already decided: the only thing left is the money, and this is
                    // where a refused attempt is retried.
                    <Button
                      size="sm"
                      className="h-8 bg-emerald-600 text-white hover:bg-emerald-700 text-xs"
                      onClick={() => {
                        setRefundManual(false);
                        setRefundReason('');
                        setRefundTarget(row);
                      }}
                    >
                      {L.execute}
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        className="h-8 bg-emerald-600 text-white hover:bg-emerald-700 text-xs"
                        onClick={() => review(row, 'approve')}
                        disabled={busyId === row.id}
                      >
                        {t('admin.refundRequestApprove')}
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        className="h-8 text-xs"
                        onClick={() => review(row, 'reject')}
                        disabled={busyId === row.id}
                      >
                        {t('admin.refundRequestReject')}
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
      {confirmDialog}

      {/* Refund confirmation: the purchase is already filled in, one click runs the refund. */}
      <Dialog open={!!refundTarget} onOpenChange={(open) => { if (!open && !refundBusy) setRefundTarget(null); }}>
        <DialogContent className="sm:max-w-lg" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
          <DialogHeader>
            <DialogTitle>{L.confirmTitle}</DialogTitle>
            <DialogDescription>{L.confirmDesc}</DialogDescription>
          </DialogHeader>
          {refundTarget && (
            <div className="space-y-3">
              <div className="rounded-lg border bg-muted/30 p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold break-words">
                      {refundTarget.student_name ?? L.none}
                      {refundTarget.student_code ? <span className="text-muted-foreground"> · {refundTarget.student_code}</span> : null}
                    </p>
                    <p className="text-xs text-muted-foreground break-words">
                      {refundTarget.subject_name ?? L.none}
                      {refundTarget.subject_code ? ` (${refundTarget.subject_code})` : ''}
                    </p>
                  </div>
                  <span className="text-base font-bold tabular-nums" dir="ltr">{money(refundTarget.amount, refundTarget.currency)}</span>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {fieldsOf(refundTarget).map((f) => (
                    <Field key={f.label} label={f.label} value={f.value} mono={f.mono} />
                  ))}
                </div>
              </div>

              <div className="rounded-md bg-emerald-50 p-2 text-xs text-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-200">
                {L.approvedNote}
              </div>

              <label className="flex items-start gap-2">
                <Checkbox checked={refundManual} onCheckedChange={(v) => setRefundManual(v === true)} className="mt-0.5" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{L.manualLabel}</span>
                  <span className="block text-[11px] text-muted-foreground">{L.manualHint}</span>
                </span>
              </label>

              <div>
                <p className="mb-1 text-xs text-muted-foreground">{L.reasonLabel}</p>
                <Input value={refundReason} onChange={(e) => setRefundReason(e.target.value)} placeholder={L.reasonPlaceholder} className="h-9 text-xs" maxLength={500} />
              </div>
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button variant="outline" size="sm" onClick={() => setRefundTarget(null)} disabled={refundBusy}>{L.close}</Button>
            <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={executeRefund} disabled={refundBusy}>
              {refundBusy ? <><Loader2 className="h-3.5 w-3.5 animate-spin me-1" />{L.executing}</> : L.execute}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
