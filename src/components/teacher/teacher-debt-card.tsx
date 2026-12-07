'use client';

import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

/**
 * What the teacher owes, in the shortest form that still answers "why".
 *
 * Labels and amounts only: the total, its two parts, then one line per debt with
 * the course code and the date. No paragraphs.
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

/** More than this many lines and the card stops being short. */
const VISIBLE_ITEMS = 3;

export default function TeacherDebtCard({ className }: { className?: string }) {
  const { t, locale } = useTranslations();
  const [data, setData] = useState<DebtData | null>(null);
  const [expanded, setExpanded] = useState(false);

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
        // A label card is not a figure the page depends on: stay quiet.
      }
    })();
    return () => { alive = false; };
  }, []);

  if (!data || data.total <= 0) return null;

  const num = (n: number) =>
    n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const total = `${num(data.total)} ${locale === 'en' ? 'EGP' : 'جنيه'}`;
  const day = (s: string | null) =>
    s
      ? new Date(s).toLocaleDateString(locale === 'en' ? 'en-GB' : 'ar-EG-u-nu-latn', {
          day: 'numeric',
          month: 'short',
        })
      : '';
  const courseLabel = (item: DebtItem) =>
    item.subjectName
      ? `${t('financial.debt.coursePrefix')} ${item.subjectName}${item.subjectCode ? ` (${item.subjectCode})` : ''}`
      : t('financial.debt.unknownCourse');
  const items = expanded ? data.items : data.items.slice(0, VISIBLE_ITEMS);
  const hidden = data.items.length - items.length;

  return (
    <Card className={`border-2 border-rose-200 bg-rose-50/40 dark:border-rose-500/30 dark:bg-rose-950/10 ${className ?? ''}`}>
      <CardContent className="space-y-1 p-3">
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm font-semibold text-rose-900 dark:text-rose-200">{t('financial.debt.title')}</span>
          <span dir="ltr" className="shrink-0 font-mono text-base font-bold tabular-nums text-rose-700 dark:text-rose-300">
            {total}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="text-foreground">{t('financial.debt.refundShare')}</span>
          <span dir="ltr" className="shrink-0 font-mono tabular-nums text-rose-700 dark:text-rose-300">{num(data.refundTotal)}</span>
        </div>
        <div className="flex items-baseline justify-between gap-2 text-xs">
          <span className="text-foreground">{t('financial.debt.fees')}</span>
          <span dir="ltr" className="shrink-0 font-mono tabular-nums text-rose-700 dark:text-rose-300">{num(data.feeTotal)}</span>
        </div>

        {items.map((item) => (
          <div key={item.id} className="flex items-baseline justify-between gap-2 text-[11px]">
            <span className="min-w-0 truncate text-muted-foreground">
              {item.reason === 'settled_share_on_refund' ? t('financial.debt.reasonRefund') : t('financial.debt.reasonFee')}{' '}
              {courseLabel(item)}
              {item.refundDate ? ` · ${day(item.refundDate)}` : ''}
            </span>
            <span dir="ltr" className="shrink-0 font-mono tabular-nums text-rose-700 dark:text-rose-300">{num(item.amount)}</span>
          </div>
        ))}

        {data.items.length > VISIBLE_ITEMS && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="text-[11px] font-medium text-rose-700 underline-offset-2 hover:underline dark:text-rose-300"
          >
            {expanded
              ? t('financial.debt.lessItems')
              : t('financial.debt.moreItems', { count: hidden })}
          </button>
        )}
      </CardContent>
    </Card>
  );
}
