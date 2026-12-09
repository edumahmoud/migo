'use client';

/**
 * Manual activation requests filed by teachers (an existing pending order plus
 * a reason). They used to live inside «الخدمات المدفوعة»; they now sit in the
 * grants section, next to the other ways a seat reaches a student without a
 * payment.
 */

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';

interface ActivationRow {
  id: string;
  status: string;
  reason: string;
  created_at: string | null;
  student_name: string | null;
  student_email: string | null;
  subject_name: string | null;
  teacher_name: string | null;
  order_amount?: number | null;
  order_currency?: string | null;
}

export default function AdminManualActivationPanel({ onCountChange }: { onCountChange?: (count: number) => void } = {}) {
  const [rows, setRows] = useState<ActivationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/manual-activation-requests', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || 'تعذّر تحميل طلبات التفعيل');
        return;
      }
      const pending = ((json.requests ?? []) as ActivationRow[]).filter((r) => r.status === 'pending');
      setRows(pending);
      onCountChange?.(pending.length);
    } catch {
      toast.error('تعذّر تحميل طلبات التفعيل');
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => { void load(); }, [load]);

  const review = useCallback(async (row: ActivationRow, action: 'approve' | 'reject') => {
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/admin/manual-activation-requests/${row.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ action, note: action === 'reject' ? 'مرفوض من قسم المنح' : '' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || 'تعذّر تنفيذ الإجراء');
        return;
      }
      toast.success(action === 'approve' ? 'تم تفعيل الطلب' : 'تم رفض الطلب');
      setRows((current) => current.filter((r) => r.id !== row.id));
    } catch {
      toast.error('تعذّر تنفيذ الإجراء');
    } finally {
      setBusyId(null);
    }
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center rounded-xl border bg-card py-8">
        <Loader2 className="h-4 w-4 animate-spin text-sky-700" />
      </div>
    );
  }

  return (
    <div className="rounded-xl border bg-card">
      <div className="border-b px-4 py-2.5">
        <h3 className="text-sm font-bold text-foreground">طلبات التفعيل اليدوي ({rows.length})</h3>
        <p className="text-[11px] text-muted-foreground">أوردرات مدفوعة معلّقة، رفعها المعلم بطلب تفعيل.</p>
      </div>
      {rows.length === 0 ? (
        <div className="px-4 py-8 text-center text-sm text-muted-foreground">لا توجد طلبات تفعيل يدوي</div>
      ) : (
        <div className="divide-y">
          {rows.map((row) => (
            <div key={row.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-0.5">
                <p className="truncate text-sm font-bold text-foreground">{row.student_name || row.student_email || '—'}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {row.subject_name || '—'}
                  {row.teacher_name ? ` · المعلم: ${row.teacher_name}` : ''}
                </p>
                <p className="truncate text-[11px] text-muted-foreground">{row.reason}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => void review(row, 'approve')}
                  disabled={busyId === row.id}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
                >
                  {busyId === row.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  تفعيل
                </button>
                <button
                  type="button"
                  onClick={() => void review(row, 'reject')}
                  disabled={busyId === row.id}
                  className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  رفض
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
