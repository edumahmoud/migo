'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
  const [query, setQuery] = useState('');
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

  const courseLabel = (name?: string | null, code?: string | null) => {
    const n = (name ?? '').trim();
    const c = (code ?? '').trim();
    if (n && c) return `${n} (${c})`;
    return n || (c ? `(${c})` : '—');
  };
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
    r.status === 'pending' ? 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-foreground'
    : r.teacher_state === 'deducted' || r.teacher_state === 'not_paid_yet' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-foreground'
    : 'bg-sky-100 text-sky-800 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground';

  // One row per purchase: the courses refunded from the same order are one
  // transaction for the student, so they are shown once with a details sheet.
  type Group = { key: string; rows: RefundRow[]; latest: string; amount: number; teacher_part: number; platform_part: number; teacher_fee: number; remaining: number; currency: string };
  // The reviewer usually has one number in hand (the transaction the student read
  // off their receipt, the course code, or the order reference), so the list is
  // filtered on those before it is grouped.
  const searched = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) =>
      [r.tx_code, r.order_code, r.order_id, r.subject_code, r.student_name, r.teacher_name]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [rows, query]);

  const groups = useMemo<Group[]>(() => {
    const map = new Map<string, Group>();
    for (const r of searched) {
      const key = r.order_id ?? r.id;
      const g = map.get(key);
      if (g) {
        g.rows.push(r);
        g.amount += r.amount;
        g.teacher_part += r.teacher_part;
        g.platform_part += r.platform_part;
        g.teacher_fee += r.teacher_fee;
        g.remaining += r.teacher_remaining;
        if (r.created_at > g.latest) g.latest = r.created_at;
      } else {
        map.set(key, { key, rows: [r], latest: r.created_at, amount: r.amount, teacher_part: r.teacher_part, platform_part: r.platform_part, teacher_fee: r.teacher_fee, remaining: r.teacher_remaining, currency: r.currency });
      }
    }
    return Array.from(map.values()).sort((a, b) => (a.latest < b.latest ? 1 : -1));
  }, [searched]);
  const [openGroup, setOpenGroup] = useState<Group | null>(null);
  const groupState = (g: Group) => (g.rows.some((r) => r.status === 'pending') ? t('refunds.pending') : stateLabel(g.rows[0]));

  const cards: Array<[string, string]> = summary
    ? teacher
      // The month's refund total and the teacher's share are shown by the monthly
      // reconciliation card above this list; these tiles only add what it does not say.
      ? [[t('refunds.sumCount'), String(summary.count)], [t('refunds.tSumRecovered'), money(summary.teacher_recovered ?? 0)], [t('refunds.tSumPending'), money(summary.teacher_pending_deduction)]]
      : [[t('refunds.sumCount'), String(summary.count)], [t('refunds.sumTotal'), money(summary.total)], [t('refunds.sumTeacher'), money(summary.teacher_part)], [t('refunds.sumPlatform'), money(summary.platform_part ?? 0)], [t('refunds.sumPending'), money(summary.teacher_pending_deduction)]]
    : [];

  return (
    <div className="space-y-4" dir={direction}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full sm:w-64">
          <Search className="absolute top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground end-3" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={direction === 'rtl'
              ? 'بحث برقم عملية الدفع أو كود المقرر أو رقم الطلب'
              : 'Search by payment transaction, course code or order number'}
            className="h-8 pe-9 text-xs"
          />
        </div>
        <Button variant="outline" size="sm" onClick={load} disabled={loading} className="h-8 shrink-0">
          <RefreshCw className={`h-3.5 w-3.5 me-1 ${loading ? 'animate-spin' : ''}`} />
          {t('refunds.refresh')}
        </Button>
      </div>

      {cards.length > 0 && (
        <div className={`grid grid-cols-2 gap-2 ${teacher ? 'lg:grid-cols-3' : 'lg:grid-cols-5'}`}>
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
          {searched.length === 0 ? (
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
                      <th className="p-3 text-start font-medium">{t('refunds.colTeacherFee')}</th>
                      {!teacher && <th className="p-3 text-start font-medium">{t('refunds.colPlatformPart')}</th>}
                      <th className="p-3 text-start font-medium">{t('refunds.colState')}</th>
                      <th className="p-3 text-start font-medium">{t('refunds.colProviderRef')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => {
                      const first = g.rows[0];
                      const many = g.rows.length > 1;
                      return (
                        <tr
                          key={g.key}
                          className={`border-b last:border-0 align-top ${many ? 'cursor-pointer hover:bg-muted/40' : ''}`}
                          onClick={many ? () => setOpenGroup(g) : undefined}
                        >
                          <td className="p-3 whitespace-nowrap">{date(g.latest)}</td>
                          <td className="p-3">{first.student_name ?? '—'}</td>
                          <td className="p-3">
                            {many ? (
                              <span className="inline-flex items-center gap-1.5">
                                <span>{g.rows.length} {t('refunds.groupCourses')}</span>
                                <span className="text-[11px] text-sky-600 dark:text-foreground">{t('refunds.details')}</span>
                              </span>
                            ) : (
                              courseLabel(first.subject_name, first.subject_code)
                            )}
                          </td>
                          {!teacher && <td className="p-3">{first.teacher_name ?? '—'}</td>}
                          <td className="p-3 tabular-nums whitespace-nowrap">{money(g.amount, g.currency)}</td>
                          <td className="p-3 tabular-nums whitespace-nowrap">{money(g.teacher_part, g.currency)}</td>
                          <td className={`p-3 tabular-nums whitespace-nowrap ${g.teacher_fee > 0 ? 'text-rose-600 dark:text-rose-300' : 'text-muted-foreground'}`}>
                            {money(g.teacher_fee, g.currency)}
                          </td>
                          {!teacher && <td className="p-3 tabular-nums whitespace-nowrap">{money(g.platform_part, g.currency)}</td>}
                          <td className="p-3">
                            <Badge variant="secondary" className={`whitespace-normal text-[11px] font-medium ${stateTone(first)}`}>{groupState(g)}</Badge>
                            {g.remaining > 0 && <div className="text-[11px] text-muted-foreground mt-1">{t('refunds.remaining')}: {money(g.remaining, g.currency)}</div>}
                          </td>
                          {/* The gateway's own refund reference: the id the provider's dashboard shows.
                              A grouped purchase has one per course, so they live in the detail dialog. */}
                          <td className="p-3 whitespace-nowrap font-mono text-[11px] text-muted-foreground" dir="ltr">
                            {many ? t('refunds.providerRefPerCourse') : (first.provider_refund_id ?? '—')}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {/* Phone cards */}
              <div className="md:hidden divide-y">
                {groups.map((g) => {
                  const first = g.rows[0];
                  const many = g.rows.length > 1;
                  return (
                    <div
                      key={g.key}
                      className={`p-3 space-y-1.5 ${many ? 'cursor-pointer active:bg-muted/40' : ''}`}
                      onClick={many ? () => setOpenGroup(g) : undefined}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-medium break-words">
                            {many ? `${g.rows.length} ${t('refunds.groupCourses')} · ${t('refunds.details')}` : courseLabel(first.subject_name, first.subject_code)}
                          </div>
                          <div className="text-xs text-muted-foreground break-words">{first.student_name ?? '—'}{!teacher && first.teacher_name ? ` · ${first.teacher_name}` : ''}</div>
                        </div>
                        <div className="text-sm font-semibold tabular-nums shrink-0" dir="ltr">{money(g.amount, g.currency)}</div>
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                        <span>{t('refunds.colTeacherPart')}: <span dir="ltr" className="tabular-nums">{money(g.teacher_part, g.currency)}</span></span>
                        <span>{t('refunds.colTeacherFee')}: <span dir="ltr" className={`tabular-nums ${g.teacher_fee > 0 ? 'text-rose-600 dark:text-rose-300' : ''}`}>{money(g.teacher_fee, g.currency)}</span></span>
                        {!teacher && <span>{t('refunds.colPlatformPart')}: <span dir="ltr" className="tabular-nums">{money(g.platform_part, g.currency)}</span></span>}
                        <span>{date(g.latest)}</span>
                        <span>{t('refunds.colProviderRef')}: <span dir="ltr" className="font-mono">{many ? t('refunds.providerRefPerCourse') : (first.provider_refund_id ?? '—')}</span></span>
                      </div>
                      <Badge variant="secondary" className={`whitespace-normal text-[11px] font-medium ${stateTone(first)}`}>{groupState(g)}{g.remaining > 0 ? ` (${t('refunds.remaining')}: ${money(g.remaining, g.currency)})` : ''}</Badge>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* One purchase, several courses: every line with its own split. */}
      <Dialog open={Boolean(openGroup)} onOpenChange={(next) => { if (!next) setOpenGroup(null); }}>
        <DialogContent showCloseButton={false} className="sm:max-w-lg" dir={direction}>
          <DialogHeader>
            <DialogTitle className="text-base">{t('refunds.groupTitle')}</DialogTitle>
          </DialogHeader>
          {openGroup && (
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-2">
              <p className="text-xs text-muted-foreground">
                {openGroup.rows[0].student_name ?? '—'} · {date(openGroup.latest)}
              </p>
              <div className="divide-y rounded-lg border">
                {openGroup.rows.map((r) => (
                  <div key={r.id} className="flex items-start justify-between gap-2 p-2.5">
                    <div className="min-w-0">
                      <div className="text-sm font-medium break-words">{courseLabel(r.subject_name, r.subject_code)}</div>
                      <div className="text-[11px] text-muted-foreground">
                        {t('refunds.colTeacherPart')}: <span dir="ltr" className="tabular-nums">{money(r.teacher_part, r.currency)}</span>
                        {' · '}{t('refunds.colTeacherFee')}: <span dir="ltr" className={`tabular-nums ${r.teacher_fee > 0 ? 'text-rose-600 dark:text-rose-300' : ''}`}>{money(r.teacher_fee, r.currency)}</span>
                        {!teacher && <> · {t('refunds.colPlatformPart')}: <span dir="ltr" className="tabular-nums">{money(r.platform_part, r.currency)}</span></>}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {t('refunds.colProviderRef')}: <span dir="ltr" className="font-mono">{r.provider_refund_id ?? '—'}</span>
                      </div>
                    </div>
                    <div className="text-sm font-semibold tabular-nums shrink-0" dir="ltr">{money(r.amount, r.currency)}</div>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-start gap-2 pt-1 text-sm">
                <span className="font-medium">{t('refunds.colAmount')}</span>
                <span className="font-semibold tabular-nums" dir="ltr">{money(openGroup.amount, openGroup.currency)}</span>
              </div>
            </div>
          )}
          {openGroup && (
            <DialogFooter>
              <Button variant="outline" onClick={() => setOpenGroup(null)}>{t('refunds.groupClose')}</Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
