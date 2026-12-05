'use client';

/**
 * TeacherMonthlyRefundsCard — what came back this month, line by line.
 *
 * The month is shown as a reconciliation a teacher can follow without knowing
 * the internals:
 *
 *   الأرباح قبل المرتجعات − حصتك من المرتجعات − رسوم بوابة يتحملها المعلم = صافي الشهر
 *
 * The gateway fee gets its own row (it used to be folded into the refunds total,
 * which left a bare negative net that read like a fine). When the fee pushes the
 * month below zero the total is not printed as a negative number: it is labelled
 * as a deduction that comes out of the next payouts, because that is what actually
 * happens — `teacher_debits` carries it into the next settlement.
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

const cents = (n: number) => Math.round(n * 100);

const money = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`;

/** One line of the month's arithmetic: a label on one side, a signed amount on the other. */
function MoneyRow({ label, amount, tone = 'default' }: { label: string; amount: number; tone?: 'default' | 'rose' }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-3 py-2">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <span
        dir="ltr"
        className={`shrink-0 font-mono text-sm font-semibold tabular-nums ${
          tone === 'rose' ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'
        }`}
      >
        {amount < 0 ? '\u2212' : ''}{money(Math.abs(amount))}
      </span>
    </div>
  );
}

export default function TeacherMonthlyRefundsCard({ month, monthOptions, onMonthChange, monthly, loading = false, openDebits }: Props) {
  const { t } = useTranslations();
  const formatAmount = (n: number) => `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP`;

  const earned = monthly?.earned ?? 0;
  const refunds = monthly?.refunds ?? 0;
  // Older payloads carry no fee split: then the whole refund is the share part.
  const fee = monthly?.refundFees ?? 0;
  const share = monthly?.refundShare ?? refunds - fee;
  const net = (cents(earned) - cents(share) - cents(fee)) / 100;
  const netDue = net < 0 ? Math.abs(net) : 0;
  // The running fee balance is its own fact only when the month's own fee does
  // not already explain it — otherwise the total row above says the same thing.
  const showFeeBalance = openDebits > 0 && (net >= 0 || cents(openDebits) > cents(fee));

  return (
    <Card className="border-2 border-rose-100 bg-rose-50/40 dark:border-rose-900/40 dark:bg-rose-950/10">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <CardTitle className="text-base flex items-center gap-2">
              <Undo2 className="h-4 w-4 text-rose-600 dark:text-rose-400" />
              {t('financial.monthly.title')}
            </CardTitle>
            <CardDescription className="mt-1">{t('financial.monthly.subtitle')}</CardDescription>
          </div>
          <Select value={month} onValueChange={(v) => onMonthChange(v)}>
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
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs text-muted-foreground">{t('financial.monthly.refundsLabel')}</p>
            <p className={`text-2xl font-bold font-mono ${refunds > 0 ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'}`}>
              {loading && !monthly ? '…' : formatAmount(refunds)}
            </p>
          </div>
          <Badge variant="secondary" className="text-xs">
            {t('financial.monthly.refundCount', { count: monthly?.refundCount ?? 0 })}
          </Badge>
        </div>

        <div className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/60 bg-background/80">
          <MoneyRow label={t('financial.monthly.earned')} amount={earned} />
          <MoneyRow label={t('financial.monthly.shareRow')} amount={-share} tone="rose" />
          {cents(fee) > 0 && <MoneyRow label={t('financial.monthly.feeRow')} amount={-fee} tone="rose" />}
          {net >= 0 ? (
            <div className="flex items-baseline justify-between gap-3 bg-muted/50 px-3 py-2.5">
              <span className="text-xs font-medium text-foreground">{t('financial.monthly.netLabel')}</span>
              <span dir="ltr" className="shrink-0 font-mono text-base font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                {formatAmount(net)}
              </span>
            </div>
          ) : (
            <div className="bg-rose-50/70 px-3 py-2.5 dark:bg-rose-950/20">
              <div className="flex items-baseline justify-between gap-3">
                <span className="text-[11px] font-semibold leading-tight text-rose-800 dark:text-rose-300">{t('financial.monthly.netDue')}</span>
                <span dir="ltr" className="shrink-0 font-mono text-base font-bold tabular-nums text-rose-700 dark:text-rose-400">
                  {formatAmount(netDue)}
                </span>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-rose-800/80 dark:text-rose-300/80">
                {t('financial.monthly.netDueHint')}
              </p>
            </div>
          )}
        </div>

        {showFeeBalance && (
          <div className="rounded-lg border border-rose-200 bg-background/80 px-3 py-2 dark:border-rose-900/50">
            <p className="text-xs font-medium text-rose-800 dark:text-rose-300">
              {t('financial.monthly.feeTotal', { amount: formatAmount(openDebits) })}
            </p>
            <p className="mt-0.5 text-[11px] text-muted-foreground">{t('financial.monthly.feeTotalHint')}</p>
          </div>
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
