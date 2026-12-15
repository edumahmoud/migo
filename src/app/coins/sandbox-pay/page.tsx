'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * What a refusal on this page means, in Arabic.
 *
 * The API answers with codes (`not_available`, `order_not_found`, …). A buyer must never be shown
 * a raw code, and must never be told a payment failed for a reason that is ours to explain.
 */
const SANDBOX_PAY_MESSAGES: Record<string, string> = {
  not_available: 'الدفع التجريبي غير متاح في هذه النسخة. لا يوجد أي خصم، ولم يُضف أي رصيد.',
  order_not_found: 'لم نجد هذا الطلب. ابدأ الشحن من صفحة الكوينز من جديد.',
  not_your_order: 'هذا الطلب ليس على حسابك الحالي.',
  invalid_signature: 'رابط الدفع غير صالح أو منتهي. ابدأ الشحن من صفحة الكوينز من جديد.',
  invalid_request: 'رابط الدفع ناقص. ابدأ الشحن من صفحة الكوينز من جديد.',
  credit_failed: 'تعذّر إضافة الرصيد. لم يُخصم منك شيء.',
};

function sandboxPayMessage(code?: string): string {
  return (code && SANDBOX_PAY_MESSAGES[code]) || 'تعذّر تأكيد الدفع التجريبي. لم يُخصم منك شيء.';
}

/** Sandbox checkout page: no card, no gateway — it confirms a test payment and credits coins. */
function SandboxPayInner() {
  const params = useSearchParams();
  const ref = params.get('ref') ?? '';
  const sig = params.get('sig') ?? '';
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle');
  const [message, setMessage] = useState('');

  async function confirm() {
    setState('busy');
    try {
      const res = await fetch('/api/coins/sandbox-pay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ ref, sig }),
      });
      const json = (await res.json()) as { success?: boolean; balance?: number; error?: string };
      if (!res.ok || !json.success) {
        setMessage(sandboxPayMessage(json.error));
        setState('error');
        return;
      }
      setMessage(`تم شحن الرصيد. رصيدك الآن ${json.balance ?? 0} كوين.`);
      setState('done');
    } catch {
      setMessage('تعذّر تأكيد الدفع التجريبي');
      setState('error');
    }
  }

  return (
    <main dir="rtl" className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <div className="rounded-2xl border border-sky-200 bg-white p-6 shadow-sm">
        <h1 className="text-lg font-bold text-slate-800">دفع تجريبي (Sandbox) — ليس بوابة دفع</h1>
        <p className="mt-2 text-sm text-slate-600">
          هذه صفحة اختبار فقط. لا يوجد أي خصم حقيقي ولا بطاقة. الضغط على الزر يؤكد الدفع التجريبي ويضيف الكوينز لرصيدك.
        </p>
        <p className="mt-2 text-xs text-slate-400 break-all">مرجع الطلب: {ref || '—'}</p>
        <button
          onClick={confirm}
          disabled={!ref || !sig || state === 'busy' || state === 'done'}
          className="mt-4 w-full rounded-xl bg-sky-600 px-4 py-3 text-sm font-semibold text-white disabled:opacity-50"
        >
          {state === 'busy' ? 'جارٍ التأكيد…' : state === 'done' ? 'تم' : 'تأكيد الدفع التجريبي'}
        </button>
        {message ? <p className="mt-3 text-sm text-slate-700">{message}</p> : null}
      </div>
    </main>
  );
}

export default function SandboxPayPage() {
  return (
    <Suspense fallback={null}>
      <SandboxPayInner />
    </Suspense>
  );
}
