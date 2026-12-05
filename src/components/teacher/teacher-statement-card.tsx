'use client';

/**
 * TeacherStatementCard — كشف حساب شهري
 *
 * One Cairo calendar month of the teacher's money, row by row:
 * opening balance → sales → refunds → payouts → closing balance, with the
 * gateway fee he still owes shown as a memo.
 *
 * Read-only: it fetches `/api/teacher/statement` and renders whatever it gets.
 * The closing balance is the same number payout eligibility uses, so the card,
 * the monthly refunds card and the payout layer tell one story.
 */

import { useCallback, useEffect, useState } from 'react';
import { FileDown, Loader2, ScrollText } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useRealtimeRefresh } from '@/lib/use-realtime-refresh';
import type { TeacherStatement } from '@/lib/finance/teacher-statement';

interface Props {
  /** YYYY-MM, shared with the monthly refunds card above. */
  month: string;
  monthOptions: { value: string; label: string }[];
  onMonthChange: (month: string) => void;
}

export default function TeacherStatementCard({ month, monthOptions, onMonthChange }: Props) {
  const { t, isRTL } = useTranslations();
  const [statement, setStatement] = useState<TeacherStatement | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const fetchStatement = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`/api/teacher/statement?month=${encodeURIComponent(month)}`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = (await res.json()) as { success?: boolean; statement?: TeacherStatement };
      if (json.success && json.statement) setStatement(json.statement);
    } catch {
      // Non-fatal: the card keeps its last numbers.
    } finally {
      if (!silent) setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    void fetchStatement();
  }, [fetchStatement]);

  useRealtimeRefresh(['financial_ledger', 'refunds', 'teacher_payouts', 'teacher_debits'], () => {
    void fetchStatement(true);
  });

  const money = (v: number) =>
    `${Number(v || 0).toLocaleString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} ${t('financial.currency')}`;

  const day = (iso: string) => {
    try {
      return new Date(iso).toLocaleDateString(isRTL ? 'ar-EG-u-nu-latn' : 'en-US', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      });
    } catch {
      return '—';
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const res = await fetch(`/api/teacher/statement?month=${encodeURIComponent(month)}&format=csv`, {
        headers: await getCachedAuthHeaders(),
      });
      if (!res.ok) throw new Error('export_failed');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `teacher-statement-${month}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError(t('financial.statement.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const totals = statement?.totals;
  const rows = statement?.rows ?? [];

  return (
    <Card className="border-2 border-sky-100 dark:border-sky-900/40 bg-gradient-to-br from-sky-50/70 to-white dark:from-sky-900/10 dark:to-transparent">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-base flex items-center gap-2">
              <ScrollText className="h-4 w-4 text-sky-600 dark:text-sky-400" />
              {t('financial.statement.title')}
            </CardTitle>
            <CardDescription className="mt-1">{t('financial.statement.subtitle')}</CardDescription>
          </div>
          <div className="flex items-center gap-2">
            <Select value={month} onValueChange={onMonthChange}>
              <SelectTrigger className="h-9 w-[11.5rem]" aria-label={t('financial.statement.month')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {monthOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="sm"
              className="h-9 text-xs"
              onClick={exportCsv}
              disabled={exporting || rows.length === 0}
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 me-1.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5 me-1.5" />}
              {t('financial.statement.export')}
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.opening')}</p>
            <p className="text-sm font-semibold font-mono">{money(totals?.opening ?? 0)}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.earned')}</p>
            <p className="text-sm font-semibold font-mono text-emerald-700 dark:text-emerald-400">{money(totals?.earned ?? 0)}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.refunds')}</p>
            <p className="text-sm font-semibold font-mono text-rose-600 dark:text-rose-400">{money(totals?.refunds ?? 0)}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.payouts')}</p>
            <p className="text-sm font-semibold font-mono">{money(totals?.payouts ?? 0)}</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-sky-200/70 dark:border-sky-900/50 bg-background/70 p-3">
          <p className="text-xs text-muted-foreground">{t('financial.statement.totals.closing')}</p>
          <p className={`text-lg font-bold font-mono ${(totals?.closing ?? 0) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
            {loading && !statement ? '…' : money(totals?.closing ?? 0)}
          </p>
        </div>

        {rows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">{t('financial.statement.empty')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <Table className="min-w-0 sm:min-w-[560px]">
              <TableHeader>
                <TableRow>
                  <TableHead className="p-1.5 text-center w-[50px] sm:w-[110px] sm:p-2">{t('financial.statement.columns.date')}</TableHead>
                  <TableHead className="p-1.5 text-center w-[54px] sm:w-[90px] sm:p-2">{t('financial.statement.columns.kind')}</TableHead>
                  <TableHead className="text-start">{t('financial.statement.columns.label')}</TableHead>
                  <TableHead className="p-1.5 text-center w-[70px] sm:w-[120px] sm:p-2">{t('financial.statement.columns.change')}</TableHead>
                  <TableHead className="hidden text-center w-[78px] sm:table-cell sm:w-[120px]">{t('financial.statement.columns.balance')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={`${r.kind}-${r.id}`}>
                    <TableCell className="p-1.5 text-center font-mono text-[10px] whitespace-nowrap sm:p-2 sm:text-[11px]">
                      {/* Phones: dd/MM without the year — the month is chosen in the header. */}
                      <span className="sm:hidden">{r.date.length >= 10 ? `${r.date.slice(8, 10)}/${r.date.slice(5, 7)}` : day(r.date)}</span>
                      <span className="hidden sm:inline">{day(r.date)}</span>
                    </TableCell>
                    <TableCell className="p-1.5 text-center sm:p-2">
                      <Badge
                        variant="secondary"
                        className={`text-[10px] ${
                          r.kind === 'refund'
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                            : r.kind === 'payout'
                              ? 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300'
                        }`}
                      >
                        {t(`financial.statement.kinds.${r.kind}`)}
                      </Badge>
                    </TableCell>
                    <TableCell className="min-w-[84px] p-1.5 text-start text-[11px] leading-snug whitespace-normal break-words sm:min-w-[110px] sm:p-2 sm:text-xs">{r.label ?? '—'}</TableCell>
                    <TableCell className={`p-1.5 text-center font-mono text-[10px] sm:p-2 sm:text-xs ${r.change < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                      {/* Phones: the number alone — the currency is in the totals above. */}
                      <span className="whitespace-nowrap sm:hidden">{money(r.change).replace(' EGP', '')}</span>
                      <span className="hidden sm:inline">{money(r.change)}</span>
                    </TableCell>
                    <TableCell className="hidden text-center font-mono text-[11px] sm:table-cell sm:text-xs">{money(r.balance)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

        {(totals?.openDebits ?? 0) > 0 && (
          <p className="text-xs text-rose-700 dark:text-rose-400">
            {t('financial.statement.debtMemo', { amount: money(totals?.openDebits ?? 0) })}
          </p>
        )}
        {(totals?.pendingRefunds ?? 0) > 0 && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            {t('financial.statement.pending', { amount: money(totals?.pendingRefunds ?? 0) })}
          </p>
        )}
        {statement && !statement.check.ok && (
          <p className="text-xs text-rose-700 dark:text-rose-400">
            {t('financial.statement.mismatch', { diff: money(statement.check.diff) })}
          </p>
        )}
        {exportError && <p className="text-xs text-rose-700 dark:text-rose-400">{exportError}</p>}
        <p className="text-[11px] leading-relaxed text-muted-foreground">{t('financial.statement.note')}</p>
      </CardContent>
    </Card>
  );
}
