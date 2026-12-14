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

import { useCallback, useEffect, useMemo, useState } from 'react';
import { FileDown, FileSpreadsheet, FileText, Loader2, Printer, ScrollText } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SortableHead } from '@/components/ui/sortable-head';
import { type SortDir } from '@/lib/ui/sort';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { downloadFile, isNativeApp } from '@/lib/native-download';
import { useReceiptViewer } from '@/components/shared/receipt-viewer';
import { useRealtimeRefresh } from '@/lib/use-realtime-refresh';
import {
  filterStatementRows,
  summarizeRows,
  type StatementFilter,
  type TeacherStatement,
} from '@/lib/finance/teacher-statement';

interface Props {
  /** YYYY-MM, shared with the monthly refunds card above. */
  month: string;
  monthOptions: { value: string; label: string }[];
  onMonthChange: (month: string) => void;
  /** Which rows to show first. Only the dev preview passes it; teachers always start on `all`. */
  initialFilter?: StatementFilter;
  /** Opens the export menu on first paint. Only the dev preview passes it (screenshots). */
  initialExportMenuOpen?: boolean;
}

const EXPORT_MIME: Record<'csv' | 'xlsx' | 'pdf', string> = {
  csv: 'text/csv;charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

export default function TeacherStatementCard({
  month, monthOptions, onMonthChange, initialFilter = 'all', initialExportMenuOpen = false,
}: Props) {
  const { t, isRTL } = useTranslations();
  const [statement, setStatement] = useState<TeacherStatement | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  // Reasons the server says its numbers may be short (a capped read, a failed fee load).
  const [warnings, setWarnings] = useState<string[]>([]);
  // The app's WebView cannot download a blob; a PDF is shown in the same in-app
  // viewer the receipts use, with تنزيل / مشاركة going through the native bridge.
  const { open: openPdf, viewer: pdfViewer } = useReceiptViewer();
  const [filter, setFilter] = useState<StatementFilter>(initialFilter);

  const fetchStatement = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`/api/teacher/statement?month=${encodeURIComponent(month)}`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = (await res.json()) as { success?: boolean; statement?: TeacherStatement; warnings?: string[] };
      if (json.success && json.statement) {
        setStatement(json.statement);
        setWarnings(json.warnings ?? []);
      }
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
  // Phones: the number alone, the currency is in the figures above and the column is narrow.
  const moneyNum = (v: number) => money(v).replace(new RegExp(`\\s*${t('financial.currency')}$`), '');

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

  /**
   * Downloads one export format. Every export is the whole month exactly as the
   * server computed it — the on-screen filter never reaches a file.
   */
  const exportFile = async (format: 'csv' | 'xlsx' | 'pdf') => {
    setExporting(true);
    setExportError(null);
    try {
      const lang = isRTL ? 'ar' : 'en';
      const res = await fetch(
        `/api/teacher/statement?month=${encodeURIComponent(month)}&format=${format}&lang=${lang}`,
        { headers: await getCachedAuthHeaders() },
      );
      if (!res.ok) throw new Error('export_failed');
      if (format === 'pdf' && isNativeApp()) {
        await openPdf(
          `/api/teacher/statement?month=${encodeURIComponent(month)}&format=pdf&lang=${lang}`,
          lang,
          { appendLang: false, title: t('financial.statement.title') },
        );
        return;
      }
      const blob = await res.blob();
      const result = await downloadFile(blob, `teacher-statement-${month}.${format}`, EXPORT_MIME[format]);
      // An old app build without the file bridge: say so instead of failing silently.
      if (result === 'unsupported') setExportError(t('financial.statement.exportUnsupported'));
    } catch {
      setExportError(t('financial.statement.exportFailed'));
    } finally {
      setExporting(false);
    }
  };

  const totals = statement?.totals;
  const rows = statement?.rows ?? [];

  // The filter is a view over the rows the server already sent: it never refetches
  // and never changes what the month really holds.
  const isFiltered = filter !== 'all';
  const viewRows = useMemo(() => (isFiltered ? filterStatementRows(rows, filter) : rows), [rows, filter, isFiltered]);
  /**
   * The balance column is a running balance, so this table only ever moves in
   * time: newest first is the same rows reversed, and each row keeps the balance
   * it had after that movement. Sorting by amount here would print balances that
   * never add up, so the other columns are not sortable.
   */
  const [dateDir, setDateDir] = useState<SortDir>('asc');
  const displayRows = useMemo(
    () => (dateDir === 'asc' ? viewRows : [...viewRows].reverse()),
    [viewRows, dateDir],
  );
  const viewTotals = useMemo(() => (isFiltered ? summarizeRows(viewRows) : null), [viewRows, isFiltered]);

  const earnedValue = viewTotals ? viewTotals.earned : (totals?.earned ?? 0);
  const teacherShareValue = viewTotals ? viewTotals.teacherShare : (totals?.teacherShare ?? 0);
  const refundsValue = viewTotals ? viewTotals.refunds : (totals?.refunds ?? 0);
  const payoutsValue = viewTotals ? viewTotals.payouts : (totals?.payouts ?? 0);
  const closingValue = viewTotals ? viewTotals.net : (totals?.closing ?? 0);
  // What a payout would actually pay now. Negative never shows: nothing to withdraw.
  const availableValue = Math.max(0, totals?.payable ?? 0);
  // Everything still inside the refund window. Shown gross, not net of a debt:
  // the teacher needs to see the money he just earned, even when a debt will
  // take it once the window passes (available + held is not the closing balance
  // when a debt eats the balance — the debt is its own line).
  const heldValue = totals?.heldInWindow ?? 0;
  // What he owes: a refund after he was already paid leaves a debt that the
  // next settlements take out of his share. Without this line the statement
  // shows "available 0" and never says why.
  const debtValue = totals?.openDebits ?? 0;
  // Sum of the balance movements shown, in cents so long decimals never drift.
  const viewMovement = viewRows.reduce((sum, r) => sum + Math.round(r.change * 100), 0) / 100;
  /** "دورة ICT — الصف الثالث (ICT-3A)" → name + the code in brackets; a payout has no course. */
  const splitLabel = (label: string | null): { name: string; code: string | null } => {
    if (!label) return { name: t('financial.statement.withdraw'), code: null };
    const m = label.match(/^(.*?)\s*\(([^()]{1,24})\)\s*$/);
    return m ? { name: m[1].trim(), code: m[2].trim() } : { name: label, code: null };
  };
  const filters: StatementFilter[] = ['all', 'sales', 'refunds'];
  // A zero in a filtered view is not a figure worth colouring: keep it quiet so
  // the eye lands on the kind that actually has rows.
  const earnedClass =
    isFiltered && earnedValue === 0 ? 'text-muted-foreground' : 'text-emerald-700 dark:text-foreground';
  const refundsClass =
    isFiltered && refundsValue === 0 ? 'text-muted-foreground' : 'text-rose-600 dark:text-rose-300';

  return (
    <Card className="border-2 border-sky-100 dark:border-border bg-gradient-to-br from-sky-50/70 to-white dark:to-transparent dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-base flex items-center gap-2">
              <ScrollText className="h-4 w-4 text-sky-600 dark:text-foreground" />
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
            <DropdownMenu defaultOpen={initialExportMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9 text-xs"
                  disabled={exporting || rows.length === 0}
                >
                  {exporting ? <Loader2 className="h-3.5 w-3.5 me-1.5 animate-spin" /> : <FileDown className="h-3.5 w-3.5 me-1.5" />}
                  {t('financial.statement.exportMenu.label')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-36">
                <DropdownMenuItem className="gap-2 text-xs" onSelect={() => void exportFile('csv')}>
                  <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                  {t('financial.statement.exportMenu.csv')}
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2 text-xs" onSelect={() => void exportFile('xlsx')}>
                  <FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600 dark:text-foreground" />
                  {t('financial.statement.exportMenu.xlsx')}
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2 text-xs" onSelect={() => void exportFile('pdf')}>
                  <Printer className="h-3.5 w-3.5 text-rose-600 dark:text-rose-300" />
                  {t('financial.statement.exportMenu.pdf')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {warnings.length > 0 && (
          <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-medium text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
            <span className="block font-bold">{t('financial.warnings.incompleteTitle')}</span>
            {warnings.map((w) => (
              <span key={w} className="block">{t(`financial.warnings.${w}`)}</span>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label={t('financial.statement.filter.label')}
            className="inline-flex rounded-lg border border-border/60 bg-background/60 p-0.5"
          >
            {filters.map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                aria-pressed={filter === f}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  filter === f
                    ? 'bg-sky-600 text-white dark:bg-sky-600 dark:text-white'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {t(`financial.statement.filter.${f}`)}
              </button>
            ))}
          </div>
          {isFiltered && (
            <span className="inline-flex items-center gap-1 rounded-md bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-800 dark:bg-white/10 dark:text-foreground">
              {t('financial.statement.filter.badge')}
              <span className="font-mono">·</span>
              <span className="font-mono">{t('financial.statement.filter.count', { count: viewTotals?.count ?? 0 })}</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.opening')}</p>
            <p className="text-sm font-semibold font-mono">{money(totals?.opening ?? 0)}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.earned')}</p>
            <p className={`text-sm font-semibold font-mono ${earnedClass}`}>{money(earnedValue)}</p>
          </div>
          <div className="rounded-lg border border-sky-200/70 bg-sky-50/50 p-2.5 dark:border-border dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.teacherShare')}</p>
            <p className="text-sm font-semibold font-mono text-sky-700 dark:text-foreground">{money(teacherShareValue)}</p>
          </div>
          <div className="rounded-lg border border-border/60 bg-background/60 p-2.5">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.refunds')}</p>
            {/* The card names the value of the refunds, so it reads as an amount: the minus stays in
                the ledger and in the statement exports, where the line is an impact figure. */}
            <p className={`text-sm font-semibold font-mono ${refundsClass}`}>{money(Math.abs(refundsValue))}</p>
            {/* The box shows his own share (the column total); the line under it says how much
                went back to students in total, so the two numbers are never confused. */}
            {!isFiltered && (totals?.refundsGross ?? 0) > 0 && (
              <p className="mt-0.5 text-[9.5px] leading-tight text-muted-foreground">
                {t('financial.statement.totals.refundsGross', { amount: money(totals?.refundsGross ?? 0) })}
              </p>
            )}
          </div>
          <div className="col-span-2 rounded-lg border border-border/60 bg-background/60 p-2.5 sm:col-span-1">
            <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.payouts')}</p>
            <p className="text-sm font-semibold font-mono">{money(payoutsValue)}</p>
          </div>
        </div>

        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 p-3 ${
            isFiltered
              ? 'border-amber-200 bg-amber-50/60 dark:border-border dark:bg-white/10'
              : 'border-sky-200/70 dark:border-border bg-background/70'
          }`}
        >
          <p className="text-xs text-muted-foreground">
            {isFiltered ? t('financial.statement.filter.closing') : t('financial.statement.totals.closing')}
          </p>
          <p className={`text-lg font-bold font-mono ${closingValue < 0 ? 'text-rose-600 dark:text-rose-300' : 'text-emerald-700 dark:text-foreground'}`}>
            {loading && !statement ? '…' : money(closingValue)}
          </p>
        </div>

        {!isFiltered && (
          <div className={`grid grid-cols-2 gap-3 ${debtValue > 0 ? 'sm:grid-cols-3' : ''}`}>
            <div className="rounded-lg border-2 border-emerald-200/70 bg-emerald-50/40 p-2.5 dark:border-border dark:bg-white/10">
              <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.available')}</p>
              <p className="text-base font-bold font-mono text-emerald-700 dark:text-foreground">
                {loading && !statement ? '…' : money(availableValue)}
              </p>
            </div>
            <div className="rounded-lg border-2 border-amber-200/70 bg-amber-50/40 p-2.5 dark:border-border dark:bg-white/10">
              <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.held')}</p>
              <p className="text-base font-bold font-mono text-amber-700 dark:text-foreground">
                {loading && !statement ? '…' : money(heldValue)}
              </p>
            </div>
            {/* What he owes sits in the same row as the two balances, in the same card shape:
                it is the third number of the same answer, not a separate warning block. */}
            {debtValue > 0 && (
              <div className="col-span-2 rounded-lg border-2 border-rose-200/70 bg-rose-50/40 p-2.5 sm:col-span-1 dark:border-border dark:bg-white/10">
                <p className="text-[11px] text-muted-foreground">{t('financial.statement.totals.debt')}</p>
                <p className="text-base font-bold font-mono text-rose-700 dark:text-foreground">
                  {loading && !statement ? '…' : money(debtValue)}
                </p>
              </div>
            )}
          </div>
        )}

        {!isFiltered && heldValue > 0 && debtValue > 0 && (
          <p className="text-[11px] leading-relaxed text-amber-700 dark:text-foreground">
            {t('financial.statement.totals.heldDebtHint', { amount: money(heldValue) })}
          </p>
        )}

        {!isFiltered && debtValue > 0 && (
          <p className="text-[11px] leading-relaxed text-rose-700 dark:text-foreground">
            {t('financial.statement.totals.debtHint')}
          </p>
        )}

        {isFiltered && (
          <p className="text-[11px] leading-relaxed text-amber-700 dark:text-foreground">
            {t('financial.statement.filter.hint')}
          </p>
        )}

        {rows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">{t('financial.statement.empty')}</p>
        ) : viewRows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">{t('financial.statement.filter.empty')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <Table className="w-full table-fixed sm:min-w-[560px] sm:table-auto">
              <TableHeader>
                <TableRow>
                  <SortableHead
                    label={t('financial.statement.columns.date')}
                    active
                    dir={dateDir}
                    onSort={setDateDir}
                    align="center"
                    className="p-1 text-center w-[38px] sm:w-[90px] sm:p-2"
                    title={t('financial.statement.columns.date')}
                  />
                  <TableHead className="p-1 text-start">{t('financial.statement.columns.label')}</TableHead>
                  <TableHead className="hidden p-1.5 text-center sm:table-cell sm:w-[110px] sm:p-2">{t('financial.statement.columns.gross')}</TableHead>
                  <TableHead className="p-1 text-center w-[62px] sm:w-[120px] sm:p-2">
                    <span className="sm:hidden">{t('financial.statement.columns.impactShort')}</span>
                    <span className="hidden sm:inline">{t('financial.statement.columns.impact')}</span>
                  </TableHead>
                  {!isFiltered && (
                    <TableHead className="p-1 text-center w-[62px] sm:w-[110px] sm:p-2">{t('financial.statement.columns.balance')}</TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {displayRows.map((r) => {
                  const { name, code } = splitLabel(r.label);
                  return (
                  <TableRow key={`${r.kind}-${r.id}`}>
                    <TableCell className="p-1 text-center font-mono text-[9.5px] whitespace-nowrap sm:p-2 sm:text-[11px]">
                      {/* Phones: dd/MM without the year, the month is chosen in the header. */}
                      <span className="sm:hidden">{r.date.length >= 10 ? `${r.date.slice(8, 10)}/${r.date.slice(5, 7)}` : day(r.date)}</span>
                      <span className="hidden sm:inline">{day(r.date)}</span>
                    </TableCell>
                    <TableCell className="p-1 text-start text-[10px] leading-snug whitespace-normal break-words sm:min-w-[150px] sm:p-2 sm:text-xs">
                      <Badge
                        variant="secondary"
                        className={`me-1 align-[1px] text-[9px] ${
                          r.kind === 'refund'
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                            : r.kind === 'payout'
                              ? 'bg-sky-100 text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground'
                              : 'bg-emerald-100 text-emerald-700 dark:bg-white/10 dark:text-foreground'
                        }`}
                      >
                        {t(`financial.statement.kinds.${r.kind}`)}
                      </Badge>
                      {name}
                      {r.refunded && (
                        <Badge
                          variant="outline"
                          className="ms-1 align-[1px] text-[9px] text-rose-600 dark:text-rose-300"
                        >
                          {t('financial.statement.refundedBadge')}
                        </Badge>
                      )}
                      {code && <span className="block text-[9px] text-muted-foreground">{code}</span>}
                      {/* The same reference on the sale and on the refund that reverses it: that is
                          what makes the two rows read as one purchase instead of two movements. */}
                      {r.ref && (
                        <span className="block font-mono text-[9px] text-muted-foreground">
                          {r.kind === 'refund'
                            ? t('financial.statement.refundOf', { ref: r.ref })
                            : t('financial.statement.saleRef', { ref: r.ref })}
                        </span>
                      )}
                      {/* The gateway's own refund reference — what the provider's dashboard
                          shows for the money that went back. Refund rows only. */}
                      {r.kind === 'refund' && r.refund_ref && (
                        <span className="block font-mono text-[9px] text-muted-foreground" dir="ltr">
                          {t('financial.statement.providerRefundRef', { ref: r.refund_ref })}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden p-1.5 text-center font-mono text-[11px] text-muted-foreground sm:table-cell sm:p-2 sm:text-xs">
                      {money(r.gross)}
                    </TableCell>
                    <TableCell className={`p-1 text-center font-mono text-[9.5px] font-semibold sm:p-2 sm:text-xs ${r.change < 0 ? 'text-rose-600 dark:text-rose-300' : 'text-emerald-700 dark:text-foreground'}`}>
                      {/* Phones: the number alone, the currency is in the totals above. */}
                      <span className="whitespace-nowrap sm:hidden">{r.change > 0 ? '+' : ''}{moneyNum(r.change)}</span>
                      <span className="hidden sm:inline">{r.change > 0 ? '+' : ''}{money(r.change)}</span>
                    </TableCell>
                    {!isFiltered && (
                      <TableCell className="p-1 text-center font-mono text-[9.5px] sm:p-2 sm:text-xs">
                        <span className="whitespace-nowrap sm:hidden">{moneyNum(r.balance)}</span>
                        <span className="hidden sm:inline">{money(r.balance)}</span>
                      </TableCell>
                    )}
                  </TableRow>
                  );
                })}
                {/* Closing row: the month's net movement and the closing balance. */}
                <TableRow className="bg-sky-50/70 hover:bg-sky-50/70 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border">
                  <TableCell colSpan={2} className="p-1.5 text-[10px] font-semibold text-sky-800 sm:p-2 sm:text-xs dark:text-foreground">
                    {isFiltered ? t('financial.statement.filter.closing') : t('financial.statement.netMovement')}
                  </TableCell>
                  <TableCell className="hidden sm:table-cell" />
                  <TableCell className={`p-1.5 text-center font-mono text-[10px] font-semibold sm:p-2 sm:text-xs ${viewMovement < 0 ? 'text-rose-600 dark:text-rose-300' : 'text-emerald-700 dark:text-foreground'}`}>
                    <span className="whitespace-nowrap sm:hidden">{moneyNum(viewMovement)}</span>
                    <span className="hidden sm:inline">{money(viewMovement)}</span>
                  </TableCell>
                  {!isFiltered && (
                    <TableCell className="p-1.5 text-center font-mono text-[10px] font-semibold text-sky-800 sm:p-2 sm:text-xs dark:text-foreground">
                      <span className="whitespace-nowrap sm:hidden">{moneyNum(closingValue)}</span>
                      <span className="hidden sm:inline">{money(closingValue)}</span>
                    </TableCell>
                  )}
                </TableRow>
              </TableBody>
            </Table>
          </div>
        )}

        {/* One line under the table, and only while it is true: refunds in flight. */}
        {!isFiltered && (totals?.pendingRefunds ?? 0) > 0 && (
          <p className="text-xs text-amber-700 dark:text-foreground">
            {t('financial.statement.pending', { amount: money(totals?.pendingRefunds ?? 0) })}
          </p>
        )}
        {!isFiltered && statement && !statement.check.ok && (
          <p className="text-xs text-rose-700 dark:text-rose-300">
            {t('financial.statement.mismatch', { diff: money(statement.check.diff) })}
          </p>
        )}
        {exportError && <p className="text-xs text-rose-700 dark:text-rose-300">{exportError}</p>}
      </CardContent>
      {pdfViewer}
    </Card>
  );
}
