'use client';

/**
 * TeacherMonthlyRefundsCard — what came back this month, deducted from the same
 * month's earnings, with the reconciliation shown inline and the open debt line.
 *
 * Display only: nothing here feeds a payout or changes a ledger row. It was
 * pulled out of TeacherFinancialSection so the same card can be rendered on its
 * own (and screenshotted) without the whole financial page.
 */

import { Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardDescription, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useTranslations } from '@/i18n/use-translations';
import type { MonthlyReconcile } from '@/lib/finance/teacher-monthly';

interface Props {
  month: string;
  monthOptions: { value: string; label: string }[];
  onMonthChange: (month: string) => void;
  monthly: MonthlyReconcile | null;
  loading?: boolean;
  openDebits: number;
}

export default function TeacherMonthlyRefundsCard({ month, monthOptions, onMonthChange, monthly, loading = false, openDebits }: Props) {
  const { t } = useTranslations();
  const formatAmount = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`;

  return (
      <Card className="border-2 border-rose-100 dark:border-rose-900/40 bg-gradient-to-br from-rose-50/70 to-white dark:from-rose-900/10 dark:to-transparent">
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <CardTitle className="text-base flex items-center gap-2">
                <Undo2 className="h-4 w-4 text-rose-600 dark:text-rose-400" />
                {t('financial.monthly.title')}
              </CardTitle>
              <CardDescription className="mt-1">{t('financial.monthly.subtitle')}</CardDescription>
            </div>
            <Select value={month} onValueChange={(v) => { if (isValidMonth(v)) setMonth(v); }}>
              <SelectTrigger className="h-9 w-[11.5rem]" aria-label={t('financial.monthly.month')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {monthOptions.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs text-muted-foreground">{t('financial.monthly.refundsLabel')}</p>
              <p className={`text-2xl font-bold font-mono ${(monthly?.refunds ?? 0) > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'}`}>
                {loading && !monthly ? '…' : formatAmount(monthly?.refunds ?? 0)}
              </p>
            </div>
            <Badge variant="secondary" className="text-xs">
              {t('financial.monthly.refundCount', { count: monthly?.refundCount ?? 0 })}
            </Badge>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-2 rounded-lg border border-border/60 bg-background/60 p-3">
            <div>
              <p className="text-[11px] text-muted-foreground">{t('financial.monthly.earned')}</p>
              <p className="text-sm font-semibold font-mono">{formatAmount(monthly?.earned ?? 0)}</p>
            </div>
            <span className="text-center font-mono text-muted-foreground">−</span>
            <div>
              <p className="text-[11px] text-muted-foreground">{t('financial.monthly.refunds')}</p>
              <p className="text-sm font-semibold font-mono text-rose-600 dark:text-rose-400">{formatAmount(monthly?.refunds ?? 0)}</p>
            </div>
            <span className="text-center font-mono text-muted-foreground">=</span>
            <div>
              <p className="text-[11px] text-muted-foreground">{t('financial.monthly.net')}</p>
              <p className={`text-sm font-bold font-mono ${(monthly?.net ?? 0) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
                {formatAmount(monthly?.net ?? 0)}
              </p>
            </div>
          </div>

          {openDebits > 0 && (
            <p className="text-xs text-rose-700 dark:text-rose-400">
              {t('financial.monthly.debt', { amount: formatAmount(openDebits) })}
            </p>
          )}

          {(monthly?.pendingRefunds ?? 0) > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {t('financial.monthly.pending', { amount: formatAmount(monthly?.pendingRefunds ?? 0) })}
            </p>
          )}
          <p className="text-[11px] leading-relaxed text-muted-foreground">{t('financial.monthly.note')}</p>
        </CardContent>
      </Card>

  );
}
