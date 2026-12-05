'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import type { RefundRow } from '@/lib/finance/refunds';

interface Summary {
  count: number; total: number; teacher_part: number; platform_part?: number;
  teacher_recovered?: number; teacher_pending_deduction: number;
}

type Role = 'admin' | 'teacher';

export default function RefundsList({ role }: { role: Role }) {
  const { t, direction } = useTranslations();
  const [rows, setRows] = useState<RefundRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const teacher = role === 'teacher';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(teacher ? '/api/teacher/refunds' : '/api/admin/refunds', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) throw new Error('failed');
      setRows(json.data as RefundRow[]);
      setSummary(json.summary as Summary);
    } catch {
      toast.error(t('refunds.failedLoad'));
    } finally {
      setLoading(false);
    }
  }, [teacher, t]);

  useEffect(() => { load(); }, [load]);

  const money = (n: number, cur = 'EGP') => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`;
  const date = (iso: string) => new Date(iso).toLocaleString(direction === 'rtl' ? 'ar-EG-u-nu-latn' : 'en-US', {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });

  const stateLabel = (r: RefundRow) => {
    if (r.status === 'pending') return t('refunds.pending');
    const p = teacher ? 't' : '';
    const k = { not_paid_yet: 'NotPaid', pending_deduction: 'PendingDeduction', partly_deducted: 'PartlyDeducted', deducted: 'Deducted' }[r.teacher_state];
    return t(p ? `refunds.t${k}` : `refunds.${k[0].toLowerCase()}${k.slice(1)}`);
  };
  const stateTone = (r: RefundRow) =>
    r.status === 'pending' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
    : r.teacher_state === 'deducted' || r.teacher_state === 'not_paid_yet' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
    : 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200';

  const cards: Array<[string, string]> = summary
    ? teacher
      ? [[t('refunds.sumCount'), String(summary.count)], [t('refunds.tSumTotal'), money(summary.total)], [t('refunds.tSumTeacher'), money(summary.teacher_part)], [t('refunds.tSumRecovered'), money(summary.teacher_recovered ?? 0)], [t('refunds.tSumPending'), money(summary.teacher_pending_deduction)]]
      : [[t('refunds.sumCount'), String(summary.count)], [t('refunds.sumTotal'), money(summary.total)], [t('refunds.sumTeacher'), money(summary.teacher_part)], [t('refunds.sumPlatform'), money(summary.platform_part ?? 0)], [t('refunds.sumPending'), money(summary.teacher_pending_deduction)]]
    : [];

  return (
    <div className="space-y-4" dir={direction}>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t('refunds.note')}</p>
        <Button variant="outline" size="sm" onClick={load} disabled={loading} className="h-8 shrink-0">
          <RefreshCw className={`h-3.5 w-3.5 me-1 ${loading ? 'animate-spin' : ''}`} />
          {t('refunds.refresh')}
        </Button>
      </div>

      {cards.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
          {cards.map(([label, value]) => (
            <div key={label} className="rounded-lg border bg-card px-3 py-2">
              <div className="text-[11px] text-muted-foreground leading-tight">{label}</div>
              <div className="text-sm font-semibold tabular-nums mt-0.5" dir="ltr" style={{ textAlign: direction === 'rtl' ? 'right' : 'left' }}>{value}</div>
            </div>
          ))}
        </div>
      )}

      <Card>
        <CardHeader className="pb-2"><CardTitle className="text-base">{t('refunds.title')}</CardTitle></CardHeader>
        <CardContent className="p-0 sm:p-0">
          {rows.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">{loading ? '…' : t('refunds.empty')}</p>
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground border-b">
                    <tr className="text-start">
                      <th className="p-3 text-start font-medium">{t('refunds.colDate')}</th>
                      <th className="p-3 text-start font-medium">{t('refunds.colStudent')}</th>
                      <th className="p-3 text-start font-medium">{t('refunds.colCourse')}</th>
                      {!teacher && <th className="p-3 text-start font-medium">{t('refunds.colTeacher')}</th>}
                      <th className="p-3 text-start font-medium">{t('refunds.colAmount')}</th>
                      <th className="p-3 text-start font-medium">{t('refunds.colTeacherPart')}</th>
                      {!teacher && <th className="p-3 text-start font-medium">{t('refunds.colPlatformPart')}</th>}
                      <th className="p-3 text-start font-medium">{t('refunds.colState')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.id} className="border-b last:border-0 align-top">
                        <td className="p-3 whitespace-nowrap">{date(r.created_at)}</td>
                        <td className="p-3">{r.student_name ?? '—'}</td>
                        <td className="p-3">{r.subject_name ?? '—'}</td>
                        {!teacher && <td className="p-3">{r.teacher_name ?? '—'}</td>}
                        <td className="p-3 tabular-nums whitespace-nowrap">{money(r.amount, r.currency)}</td>
                        <td className="p-3 tabular-nums whitespace-nowrap">{money(r.teacher_part, r.currency)}</td>
                        {!teacher && <td className="p-3 tabular-nums whitespace-nowrap">{money(r.platform_part, r.currency)}</td>}
                        <td className="p-3">
                          <Badge variant="secondary" className={`whitespace-normal text-[11px] font-medium ${stateTone(r)}`}>{stateLabel(r)}</Badge>
                          {r.teacher_remaining > 0 && r.status === 'completed' && (
                            <div className="text-[11px] text-muted-foreground mt-1">{t('refunds.remaining')}: {money(r.teacher_remaining, r.currency)}</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {/* Phone cards */}
              <div className="md:hidden divide-y">
                {rows.map((r) => (
                  <div key={r.id} className="p-3 space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium break-words">{r.subject_name ?? '—'}</div>
                        <div className="text-xs text-muted-foreground break-words">{r.student_name ?? '—'}{!teacher && r.teacher_name ? ` · ${r.teacher_name}` : ''}</div>
                      </div>
                      <div className="text-sm font-semibold tabular-nums shrink-0" dir="ltr">{money(r.amount, r.currency)}</div>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                      <span>{t('refunds.colTeacherPart')}: <span dir="ltr" className="tabular-nums">{money(r.teacher_part, r.currency)}</span></span>
                      {!teacher && <span>{t('refunds.colPlatformPart')}: <span dir="ltr" className="tabular-nums">{money(r.platform_part, r.currency)}</span></span>}
                      <span>{date(r.created_at)}</span>
                    </div>
                    <Badge variant="secondary" className={`whitespace-normal text-[11px] font-medium ${stateTone(r)}`}>{stateLabel(r)}{r.teacher_remaining > 0 && r.status === 'completed' ? ` (${t('refunds.remaining')}: ${money(r.teacher_remaining, r.currency)})` : ''}</Badge>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
