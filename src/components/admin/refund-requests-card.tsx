'use client';

/**
 * Open student refund requests. Approving closes the request and tells the
 * student; the money still moves from the ledger row's own refund action.
 */

import { useCallback, useEffect, useState } from 'react';
import { Inbox, Loader2, RefreshCw } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from 'sonner';

interface RefundRequestRow {
  id: string;
  order_id: string;
  student_name: string | null;
  subject_name: string | null;
  amount: number | null;
  currency: string | null;
  reason: string | null;
  created_at: string;
}

export default function RefundRequestsCard({ role = 'admin' }: { role?: 'admin' | 'teacher' }) {
  const { t, locale } = useTranslations();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [rows, setRows] = useState<RefundRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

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
      </CardHeader>
      <CardContent>
        {loading ? (
          <div className="flex items-center justify-center py-6 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">{t('admin.refundRequestsEmpty')}</p>
        ) : (
          <div className="divide-y">
            {rows.map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">
                    {row.student_name ?? '—'} — {row.subject_name ?? '—'}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {row.amount !== null ? `${Number(row.amount).toFixed(2)} ${row.currency ?? ''}` : ''}
                    {' · '}
                    {new Date(row.created_at).toLocaleDateString(locale === 'ar' ? 'ar-EG' : 'en-GB')}
                    {row.reason ? ` · ${row.reason}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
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
                    variant="outline"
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
