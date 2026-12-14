'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, RotateCcw } from 'lucide-react';
import { tr } from '@/lib/tr';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface Course {
  ledger_id: string; subject_name: string; student_name: string; teacher_name: string;
  price: number; teacher_share: number; platform_share: number; gateway_fee: number;
  status: string; created_at: string; currency: string; refunded_amount: number; refundable: boolean;
  refunds: Array<{ amount: number; mode: string; status: string; created_at: string }>;
}
interface Detail {
  success: boolean; error?: string;
  gateway_txn_id: string | null; gateway_order_id?: string | null; internal_order_id?: string | null;
  created_at: string; currency: string; student_name: string; manual: boolean;
  paid_total: number; refunded_total: number; refundable_total: number;
  courses: Course[];
  totals: { price: number; teacher_share: number; platform_share: number; gateway_fee: number };
}

export interface PurchaseRef { txn?: string | null; ledgerId?: string }

const STATUS_AR: Record<string, string> = { paid: 'مدفوعة', settled: 'مسوّاة', refunded: 'مستردة', reversed: 'معكوسة', pending: 'معلقة', failed: 'فاشلة' };
const STATUS_EN: Record<string, string> = { paid: 'Paid', settled: 'Settled', refunded: 'Refunded', reversed: 'Reversed', pending: 'Pending', failed: 'Failed' };
const money = (n: number, c: string) => `${(Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${c}`;
const when = (iso: string) => { try { return new Date(iso).toLocaleString('ar-EG-u-nu-latn', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }); } catch { return '—'; } };

/**
 * One purchase (all courses paid with the same gateway transaction): details, refunds so far,
 * and a refund by course. Prices are read from the database; a course is refunded in full.
 */
export function PurchaseDetailDialog({ open, onClose, purchase, role, canRefund, onChanged }: {
  open: boolean; onClose: () => void; purchase: PurchaseRef | null; role: 'admin' | 'teacher' | 'agent';
  canRefund: boolean; onChanged?: () => void;
}) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [needManual, setNeedManual] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const pTxn = purchase?.txn ?? null;
  const pLedger = purchase?.ledgerId ?? '';
  const hasPurchase = !!purchase;
  const load = useCallback(async () => {
    if (!hasPurchase) return;
    setLoading(true);
    try {
      const qs = pTxn ? `txn=${encodeURIComponent(pTxn)}` : `ledger=${encodeURIComponent(pLedger)}`;
      const res = await fetch(`/api/finance/purchase-detail?${qs}`, { headers: await getCachedAuthHeaders() });
      const json = (await res.json()) as Detail;
      if (!json.success) { toast.error(json.error || tr('تعذّر تحميل العملية', 'Could not load the purchase')); setDetail(null); }
      else setDetail(json);
    } catch { toast.error(tr('تعذّر تحميل العملية', 'Could not load the purchase')); }
    finally { setLoading(false); }
  }, [hasPurchase, pTxn, pLedger]);

  useEffect(() => {
    if (open) { setPicked(new Set()); setNeedManual(false); setConfirming(false); void load(); } else { setDetail(null); }
  }, [open, load]);

  const chosen = useMemo(() => (detail?.courses ?? []).filter((c) => picked.has(c.ledger_id)), [detail, picked]);
  const chosenTotal = Math.round(chosen.reduce((s, c) => s + (c.price - c.refunded_amount), 0) * 100) / 100;
  const cur = detail?.currency ?? 'EGP';
  const overCap = !!detail && chosenTotal > detail.refundable_total + 0.001;
  const refundable = (detail?.courses ?? []).filter((c) => c.refundable);

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const run = async (manual: boolean) => {
    if (!detail || chosen.length === 0 || busy) return;
    setBusy(true);
    try {
      const url = role === 'admin' ? '/api/admin/financial-ledger/refund-batch' : role === 'agent' ? '/api/agent/refunds' : '/api/teacher/refunds';
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ ledger_ids: chosen.map((c) => c.ledger_id), ...(manual ? { manual: true } : {}) }),
      });
      const json = await res.json();
      if (json.code === 'manual_required' && !manual) { setNeedManual(true); setConfirming(false); return; }
      if (json.success) {
        toast.success(tr('تم الاسترداد', 'Refund done'));
        setPicked(new Set()); setNeedManual(false); setConfirming(false);
        onChanged?.(); await load();
      } else {
        toast.error(json.message || json.error || tr('تعذّر الاسترداد', 'Refund failed'));
        if (json.partial) { onChanged?.(); await load(); }
      }
    } catch { toast.error(tr('تعذّر الاسترداد', 'Refund failed')); }
    finally { setBusy(false); }
  };

  const statusLabel = (s: string) => tr(STATUS_AR[s] ?? s, STATUS_EN[s] ?? s);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent showCloseButton={false} className="full-bleed-dialog flex max-h-[80dvh] max-w-2xl flex-col gap-0 overflow-hidden p-0" dir="rtl">
        <DialogHeader className="shrink-0 border-b bg-background px-6 pb-3 pt-5">
          <DialogTitle>{tr('تفاصيل عملية الشراء', 'Purchase details')}</DialogTitle>
          <DialogDescription className="space-y-1">
            <span className="block">
              {tr('رقم عملية البوابة', 'Gateway transaction')}:{' '}
              <span className="font-mono" dir="ltr">{detail?.gateway_txn_id || (detail?.manual ? tr('دفع نقدي أو يدوي', 'Cash or manual') : '—')}</span>
            </span>
            <span className="block">
              {tr('رقم الطلب لدى البوابة', 'Gateway order id')}:{' '}
              <span className="font-mono" dir="ltr">{detail?.gateway_order_id || '—'}</span>
            </span>
            <span className="block">
              {tr('رقم الطلب الداخلي', 'Internal order id')}:{' '}
              <span className="font-mono" dir="ltr">{detail?.internal_order_id || '—'}</span>
            </span>
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 pb-4 pt-4">
        {loading && !detail ? (
          <div className="flex justify-center py-10"><Loader2 className="h-6 w-6 animate-spin" /></div>
        ) : detail ? (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-2 rounded-lg border p-3">
              <div><p className="text-xs text-muted-foreground">{tr('التاريخ', 'Date')}</p><p>{when(detail.created_at)}</p></div>
              <div><p className="text-xs text-muted-foreground">{tr('الطالب', 'Student')}</p><p>{detail.student_name}</p></div>
              <div><p className="text-xs text-muted-foreground">{tr('إجمالي المدفوع لهذه العملية', 'Paid in this purchase')}</p><p className="font-semibold">{money(detail.paid_total, cur)}</p></div>
              <div><p className="text-xs text-muted-foreground">{tr('المسترد حتى الآن', 'Refunded so far')}</p><p className="font-semibold">{money(detail.refunded_total, cur)}</p></div>
            </div>

            <div className="space-y-2">
              <p className="font-medium">{tr('المقررات', 'Courses')}</p>
              {detail.courses.map((c) => (
                <div key={c.ledger_id} className="rounded-lg border p-3 space-y-2">
                  <div className="flex items-start gap-3">
                    {canRefund && (
                      <Checkbox
                        className="mt-1"
                        checked={picked.has(c.ledger_id)}
                        disabled={!c.refundable || busy}
                        onCheckedChange={() => toggle(c.ledger_id)}
                        aria-label={tr('اختيار المقرر للاسترداد', 'Select course for refund')}
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold">{c.subject_name}</p>
                        <div className="flex items-center gap-2">
                          <Badge variant="secondary">{statusLabel(c.status)}</Badge>
                          <span className="font-semibold">{money(c.price, c.currency)}</span>
                        </div>
                      </div>
                      <div className="mt-1 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                        <span>{tr('حصة المعلم', 'Teacher')}: {money(c.teacher_share, c.currency)}</span>
                        <span>{tr('حصة المنصة', 'Platform')}: {money(c.platform_share, c.currency)}</span>
                        <span>{tr('الرسوم', 'Fees')}: {money(c.gateway_fee, c.currency)}</span>
                      </div>
                      {role === 'admin' && <p className="mt-1 text-xs text-muted-foreground">{tr('المعلم', 'Teacher')}: {c.teacher_name}</p>}
                      {c.refunds.length > 0 && (
                        <ul className="mt-2 space-y-1 text-xs">
                          {c.refunds.map((f, i) => (
                            <li key={i} className="flex justify-between rounded bg-rose-50 px-2 py-1 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
                              <span>{tr('استرداد', 'Refund')} {f.mode === 'gateway' ? tr('عبر البوابة', 'via gateway') : tr('يدوي', 'manual')} ({f.status === 'completed' ? tr('مكتمل', 'done') : f.status === 'pending' ? tr('قيد المعالجة', 'processing') : tr('فشل', 'failed')}) · {when(f.created_at)}</span>
                              <span className="font-medium">{money(f.amount, c.currency)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-4 gap-2 rounded-lg bg-muted/40 p-3 text-xs">
              <div><p className="text-muted-foreground">{tr('الإجمالي', 'Total')}</p><p className="font-semibold">{money(detail.totals.price, cur)}</p></div>
              <div><p className="text-muted-foreground">{tr('حصة المعلم', 'Teacher')}</p><p className="font-semibold">{money(detail.totals.teacher_share, cur)}</p></div>
              <div><p className="text-muted-foreground">{tr('حصة المنصة', 'Platform')}</p><p className="font-semibold">{money(detail.totals.platform_share, cur)}</p></div>
              <div><p className="text-muted-foreground">{tr('الرسوم', 'Fees')}</p><p className="font-semibold">{money(detail.totals.gateway_fee, cur)}</p></div>
            </div>

            {canRefund && refundable.length > 0 && (
              <div className="space-y-2 rounded-lg border border-rose-200 p-3">
                <p className="font-medium">{tr('استرداد مقررات', 'Refund courses')}</p>
                <p className="text-xs text-muted-foreground">{tr('اختر المقرر أو المقررات. يُسترد سعر المقرر كاملًا ولا يمكن استرداد جزء منه.', 'Pick the courses. A course is refunded in full, never in part.')}</p>
                {overCap && <p className="text-xs text-rose-600 dark:text-rose-300">{tr('الإجمالي يتجاوز المتبقي من المدفوع لهذه العملية.', 'The total is above what is left of this purchase.')}</p>}
                {needManual && (
                  <p className="rounded bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-500/15 dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                    {tr('لا توجد معاملة إلكترونية لهذه العملية (دفع نقدي أو تفعيل يدوي). سيُسجَّل الاسترداد في النظام فقط، وعليك إعادة المبلغ للطالب بنفسك.', 'No electronic transaction (cash or manual activation). The refund is only recorded; return the money to the student yourself.')}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : null}
        </div>

        <DialogFooter className="shrink-0 !flex-col gap-2 border-t bg-background px-6 pb-4 pt-3 sm:!flex-col sm:space-x-0">
          {canRefund && detail && refundable.length > 0 && (
            <div className="flex w-full items-center justify-between rounded-lg bg-rose-50 px-3 py-2 text-sm dark:bg-rose-950/30">
              <span className="font-medium">{tr('إجمالي الاسترداد المختار', 'Selected refund total')}</span>
              <span className="text-lg font-bold" dir="ltr">{money(chosenTotal, cur)}</span>
            </div>
          )}
          {canRefund && detail && refundable.length > 0 && (
            confirming || needManual ? (
              <>
                <Button variant="destructive" disabled={busy || chosen.length === 0 || overCap} onClick={() => void run(needManual)}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                  {tr(`تأكيد استرداد ${money(chosenTotal, cur)}`, `Confirm refund of ${money(chosenTotal, cur)}`)}
                </Button>
                <Button variant="outline" disabled={busy} onClick={() => { setConfirming(false); setNeedManual(false); }}>{tr('رجوع', 'Back')}</Button>
              </>
            ) : (
              <Button variant="destructive" disabled={chosen.length === 0 || overCap || busy} onClick={() => setConfirming(true)}>
                <RotateCcw className="h-4 w-4" />{chosen.length > 0 ? tr(`استرداد المختار (${money(chosenTotal, cur)})`, `Refund selected (${money(chosenTotal, cur)})`) : tr('استرداد المقررات المختارة', 'Refund selected courses')}
              </Button>
            )
          )}
          <Button variant="outline" disabled={busy} onClick={onClose}>{tr('إغلاق', 'Close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
