'use client';

import { Coins } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import type { InsufficientCoinsInfo } from '@/lib/coins/insufficient';

/**
 * «رصيد الكوينز غير كافٍ» — shown when the server refuses a billable AI action with 402.
 *
 * It names the balance the account has and the coins the action needs, and its primary button
 * goes straight to «الكوينز». The numbers come from the refusal itself, never from a guess here.
 */
export default function InsufficientCoinsDialog({
  info,
  onClose,
  onGoToCoins,
}: {
  info: InsufficientCoinsInfo | null;
  onClose: () => void;
  onGoToCoins: () => void;
}) {
  const format = (value: number) => value.toLocaleString('ar-EG');

  return (
    <Dialog open={info !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent dir="rtl" className="sm:max-w-md" data-testid="insufficient-coins-dialog">
        <DialogHeader>
          <div className="mx-auto mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-sky-600">
            <Coins className="h-6 w-6" aria-hidden />
          </div>
          <DialogTitle className="text-center text-lg font-bold text-slate-900">
            رصيد الكوينز غير كافٍ
          </DialogTitle>
          <DialogDescription className="text-center text-sm leading-6 text-slate-500">
            هذه العملية تعمل بالكوينز، ورصيدك الحالي لا يكفيها. اشحن الكوينز ثم أعد المحاولة.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 text-center">
          <div>
            <p className="text-xs text-slate-500">رصيدك الحالي</p>
            <p className="flex items-baseline justify-center gap-1 text-xl font-bold tabular-nums text-slate-900">
              {format(info?.balance ?? 0)}
              <span className="text-xs font-medium text-slate-500">كوين</span>
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">المطلوب لهذه العملية</p>
            <p className="flex items-baseline justify-center gap-1 text-xl font-bold tabular-nums text-sky-700">
              {format(info?.needed ?? 0)}
              <span className="text-xs font-medium text-sky-700/70">كوين</span>
            </p>
          </div>
        </div>

        <DialogFooter className="mt-2 flex-row-reverse gap-2 sm:justify-start">
          <Button onClick={onGoToCoins} className="flex-1 bg-sky-600 text-white hover:bg-sky-700">
            الكوينز
          </Button>
          <Button onClick={onClose} variant="outline" className="flex-1">
            إغلاق
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
