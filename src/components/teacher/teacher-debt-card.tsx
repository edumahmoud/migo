'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

/**
 * What the teacher owes, and why.
 *
 * A refund after he was already paid leaves a debt on his account, and the
 * gateway fee on a refund he initiated can leave one too. Both are netted at
 * settlement, so without this card the money simply disappears from his page.
 *
 * The figure is the same `teacher_debits` balance the payout layer deducts and
 * the statement subtracts from "available". Nothing is recalculated here.
 * Renders nothing when he owes nothing.
 */

interface DebtItem {
  id: string;
  reason: string | null;
  amount: number;
  bookedAmount: number;
  createdAt: string | null;
  refundId: string | null;
  refundAmount: number | null;
  refundDate: string | null;
  subjectName: string | null;
  subjectCode: string | null;
}

interface DebtData {
  total: number;
  feeTotal: number;
  refundTotal: number;
  items: DebtItem[];
}

export default function TeacherDebtCard({ className }: { className?: string }) {
  const { t, locale } = useTranslations();
  const [data, setData] = useState<DebtData | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/teacher/debts', { headers: await getCachedAuthHeaders() });
        const json = await res.json();
        if (!alive || !json?.success) return;
        setData({
          total: Number(json.total ?? 0),
          feeTotal: Number(json.feeTotal ?? 0),
          refundTotal: Number(json.refundTotal ?? 0),
          items: Array.isArray(json.items) ? json.items : [],
        });
      } catch {
        // An explanation card is not a figure the page depends on: stay quiet.
      }
    })();
    return () => { alive = false; };
  }, []);

  if (!data || data.total <= 0) return null;

  const money = (n: number) =>
    `${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${locale === 'en' ? 'EGP' : 'جنيه'}`;
  const day = (s: string | null) =>
    s
      ? new Date(s).toLocaleDateString(locale === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
        })
      : '';
  // «دورة ICT (YLLC4N)» — the course name with its code, as the statement prints it.
  const courseLabel = (item: DebtItem) =>
    item.subjectName
      ? `${t('financial.debt.coursePrefix')} ${item.subjectName}${item.subjectCode ? ` (${item.subjectCode})` : ''}`
      : t('financial.debt.unknownCourse');

  return (
    <Card className={`border-2 border-rose-200 bg-rose-50/40 dark:border-rose-500/30 dark:bg-rose-950/10 ${className ?? ''}`}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-300" />
            <div>
              <p className="text-sm font-semibold text-rose-900 dark:text-rose-200">{t('financial.debt.title')}</p>
              <p className="text-[11px] leading-relaxed text-rose-800/80 dark:text-rose-300/80">{t('financial.debt.intro')}</p>
            </div>
          </div>
          <p dir="ltr" className="shrink-0 font-mono text-xl font-bold tabular-nums text-rose-700 dark:text-rose-300">
            {money(data.total)}
          </p>
        </div>

        <div className="divide-y divide-rose-200/70 overflow-hidden rounded-lg border border-rose-200/70 bg-background/80 dark:divide-rose-500/20 dark:border-rose-500/20">
          {data.refundTotal > 0 && (
            <div className="flex items-baseline justify-between gap-3 px-3 py-2">
              <span className="text-xs text-foreground">{t('financial.debt.refundShare')}</span>
              <span dir="ltr" className="shrink-0 font-mono text-sm tabular-nums text-rose-700 dark:text-rose-300">{money(data.refundTotal)}</span>
            </div>
          )}
          {data.feeTotal > 0 && (
            <div className="flex items-baseline justify-between gap-3 px-3 py-2">
              <span className="text-xs text-foreground">{t('financial.debt.fees')}</span>
              <span dir="ltr" className="shrink-0 font-mono text-sm tabular-nums text-rose-700 dark:text-rose-300">{money(data.feeTotal)}</span>
            </div>
          )}
        </div>

        {data.items.length > 0 && (
          <div className="space-y-1">
            <p className="text-[11px] font-medium text-rose-900 dark:text-rose-200">{t('financial.debt.itemsTitle')}</p>
            <ul className="space-y-1">
              {data.items.map((item) => (
                <li key={item.id} className="flex flex-wrap items-baseline justify-between gap-2 rounded-md bg-background/60 px-2 py-1.5 text-[11px] dark:bg-white/5">
                  <span className="min-w-0">
                    <span className="font-medium text-foreground">
                      {item.reason === 'settled_share_on_refund' ? t('financial.debt.reasonRefund') : t('financial.debt.reasonFee')}
                    </span>
                    <span className="text-muted-foreground"> — {courseLabel(item)}{item.refundDate ? ` · ${day(item.refundDate)}` : ''}</span>
                  </span>
                  <span dir="ltr" className="shrink-0 font-mono tabular-nums text-rose-700 dark:text-rose-300">{money(item.amount)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="text-[11px] leading-relaxed text-muted-foreground">{t('financial.debt.settleHint')}</p>
      </CardContent>
    </Card>
  );
}
