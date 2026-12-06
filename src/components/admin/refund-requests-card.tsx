'use client';

/**
 * Open student refund requests, shown as full purchase cards so a reviewer can
 * decide without opening anything else: the gateway transaction number the
 * student reads off their receipt, the order reference, course and student
 * codes, the amount and how it was paid, the payment and activation dates, the
 * plan length and the student's own reason.
 *
 * Approving closes the request and tells the student; the money still moves
 * from the ledger row's own refund action.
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
  reason: string | null;
  status: string;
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
  },
};

export default function RefundRequestsCard({ role = 'admin' }: { role?: 'admin' | 'teacher' }) {
  const { t, locale } = useTranslations();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [rows, setRows] = useState<RefundRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const L = locale === 'ar' ? LABELS.ar : LABELS.en;
  const dateFmt = (iso: string | null) => {
    if (!iso) return L.none;
    return new Date(iso).toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
      year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    });
  };
  const money = (n: number | null, cur: string | null) =>
    n === null ? L.none : `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur ?? ''}`.trim();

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
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setBusyId(null);
    }
  };

  const Field = ({ label, value, mono }: { label: string; value: string; mono?: boolean }) => (
    <div className="min-w-0">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className={`text-sm font-medium text-foreground break-words ${mono ? 'font-mono tabular-nums' : ''}`} dir={mono ? 'ltr' : undefined}>
        {value}
      </p>
    </div>
  );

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
                    <span className="text-sm font-bold tabular-nums" dir="ltr">{money(row.amount, row.currency)}</span>
                    <Badge variant="secondary" className="text-[10px]">{row.status}</Badge>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                  <Field label={L.tx} value={row.tx_code ?? L.none} mono />
                  <Field label={L.order} value={row.order_ref ?? row.order_id} mono />
                  <Field label={L.course} value={row.subject_code ?? L.none} mono />
                  <Field label={L.student} value={row.student_code ?? L.none} mono />
                  <Field label={L.method} value={row.payment_method ?? L.none} />
                  <Field label={L.plan} value={row.plan_days ? `${row.plan_days} ${L.days}` : L.none} />
                  <Field label={L.paidAt} value={dateFmt(row.paid_at)} />
                  <Field label={L.activatedAt} value={dateFmt(row.activated_at)} />
                  <Field label={L.requestedAt} value={dateFmt(row.created_at)} />
                </div>

                {row.reason ? (
                  <div className="mt-2 rounded-md bg-muted/50 p-2">
                    <p className="text-[11px] text-muted-foreground">{L.reason}</p>
                    <p className="text-xs text-foreground break-words">{row.reason}</p>
                  </div>
                ) : null}

                <div className="mt-3 flex items-center gap-1.5">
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
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
      {confirmDialog}
    </Card>
  );
}
