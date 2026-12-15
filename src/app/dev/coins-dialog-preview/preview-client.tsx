'use client';

import { useState } from 'react';
import InsufficientCoinsDialog from '@/components/shared/insufficient-coins-dialog';
import type { InsufficientCoinsInfo } from '@/lib/coins/insufficient';

export default function CoinsDialogPreviewClient() {
  const [info, setInfo] = useState<InsufficientCoinsInfo | null>({ balance: 0, needed: 4 });

  return (
    <main dir="rtl" className="min-h-screen space-y-6 bg-slate-50 p-6">
      <div className="mx-auto max-w-md rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p className="font-semibold">معاينة محلية ببيانات تجريبية</p>
        <p className="mt-1 text-xs leading-5">
          هذه الصفحة تُعرض من نسخة التطوير فقط، بلا قاعدة بيانات وبلا بوابة دفع. الرصيد والمطلوب هنا
          مثالان للعرض، وفي التطبيق يأتيان من رفض السيرفر نفسه.
        </p>
      </div>

      <div className="mx-auto flex max-w-md flex-col gap-3">
        <button
          type="button"
          onClick={() => setInfo({ balance: 0, needed: 4 })}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
        >
          عرض: الرصيد ٠ والمطلوب ٤
        </button>
        <button
          type="button"
          onClick={() => setInfo({ balance: 2, needed: 10 })}
          className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
        >
          عرض: الرصيد ٢ والمطلوب ١٠
        </button>
      </div>

      <InsufficientCoinsDialog
        info={info}
        onClose={() => setInfo(null)}
        onGoToCoins={() => setInfo(null)}
      />
    </main>
  );
}
