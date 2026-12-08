'use client';

/**
 * Admin screen: enrolments a teacher added by hand to a PAID course.
 *
 * These carry no order and no payment, so they land as `pending` and stay
 * closed until someone here approves them. The endpoint is
 * /api/admin/enrollments/[id]/review.
 */

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Check, X, ClipboardList } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';

interface PendingEnrollment {
  id: string;
  student_id: string;
  student_name: string;
  subject_id: string;
  subject_name: string;
  teacher_name: string;
  requested_at: string | null;
}

export default function AdminPendingEnrollmentsSection() {
  const { t } = useTranslations();
  const [rows, setRows] = useState<PendingEnrollment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/enrollments/pending', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('pendingEnrollments.loadFailed'));
        return;
      }
      setRows((json.enrollments ?? []) as PendingEnrollment[]);
    } catch {
      toast.error(t('pendingEnrollments.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const review = useCallback(
    async (row: PendingEnrollment, action: 'approve' | 'reject') => {
      setBusyId(row.id);
      try {
        const res = await fetch(`/api/admin/enrollments/${row.id}/review`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
          body: JSON.stringify({ action }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          toast.error(json.error || t('pendingEnrollments.actionFailed'));
          return;
        }
        toast.success(action === 'approve' ? t('pendingEnrollments.approved') : t('pendingEnrollments.rejected'));
        setRows((current) => current.filter((r) => r.id !== row.id));
      } catch {
        toast.error(t('pendingEnrollments.actionFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [t],
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <ClipboardList className="h-5 w-5 text-sky-700 dark:text-foreground" />
        <h2 className="text-lg font-bold text-foreground">{t('pendingEnrollments.title')}</h2>
      </div>
      <p className="text-sm text-muted-foreground">{t('pendingEnrollments.subtitle')}</p>

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border bg-card py-10">
          <Loader2 className="h-5 w-5 animate-spin text-sky-700" />
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          {t('pendingEnrollments.empty')}
        </div>
      ) : (
        <div className="divide-y rounded-xl border bg-card">
          {rows.map((row) => (
            <div key={row.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1">
                <p className="truncate text-sm font-bold text-foreground">{row.student_name || '—'}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {row.subject_name || '—'}
                  {row.teacher_name ? ` · ${t('pendingEnrollments.teacher')}: ${row.teacher_name}` : ''}
                </p>
                {row.requested_at && (
                  <p className="text-xs text-muted-foreground">
                    {t('pendingEnrollments.requestedAt')}: {new Date(row.requested_at).toLocaleDateString('ar-EG')}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void review(row, 'approve')}
                  disabled={busyId === row.id}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
                >
                  {busyId === row.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  {t('pendingEnrollments.approve')}
                </button>
                <button
                  type="button"
                  onClick={() => void review(row, 'reject')}
                  disabled={busyId === row.id}
                  className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  {t('pendingEnrollments.reject')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
