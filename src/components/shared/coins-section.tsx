'use client';

import { useCallback, useEffect, useState } from 'react';
import { Coins, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * «الكوينز» — the user's balance and the published packages.
 * Buying creates a coin order on the Coins rail only: nothing here touches a course, an
 * enrolment or a subscription. In sandbox the checkout link leads to the test payment page.
 */

interface PackageRow {
  id: string;
  name: string;
  coins: number;
  price_egp: number;
  currency: string;
  sort_order: number;
}

export default function CoinsSection({ preview }: { preview?: { balance: number; packages: PackageRow[] } } = {}) {
  const [balance, setBalance] = useState<number | null>(preview ? preview.balance : null);
  const [packages, setPackages] = useState<PackageRow[]>(preview?.packages ?? []);
  const [loading, setLoading] = useState(!preview);
  const [buying, setBuying] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getCachedAuthHeaders();
      const [balanceRes, packagesRes] = await Promise.all([
        fetch('/api/coins/balance', { headers }),
        fetch('/api/coins/packages', { headers }),
      ]);
      const balanceJson = (await balanceRes.json()) as { balance?: number };
      const packagesJson = (await packagesRes.json()) as { packages?: PackageRow[] };
      setBalance(Number(balanceJson.balance ?? 0));
      setPackages(packagesJson.packages ?? []);
    } catch {
      toast.error('تعذّر تحميل رصيد الكوينز');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (!preview) void load(); }, [load, preview]);

  async function buy(pkg: PackageRow) {
    setBuying(pkg.id);
    try {
      const res = await fetch('/api/coins/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ packageId: pkg.id }),
      });
      const json = (await res.json()) as { success?: boolean; mode?: 'mock' | 'provider'; order?: { checkout_url?: string }; error?: string };
      if (!res.ok || !json.success || !json.order?.checkout_url) {
        toast.error(json.error ?? 'تعذّر بدء الشحن');
        return;
      }
      if (json.mode === 'mock') {
        // Be explicit: this is a test payment, not a real gateway.
        toast.warning('دفع تجريبي (Sandbox): لا يوجد خصم حقيقي. اضغط تأكيد الدفع في الصفحة التالية.');
      }
      window.location.href = json.order.checkout_url;
    } catch {
      toast.error('تعذّر بدء الشحن');
    } finally {
      setBuying(null);
    }
  }

  return (
    <section dir="rtl" className="space-y-4">
      <div className="rounded-2xl border border-sky-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
            <Coins className="h-5 w-5" />
          </span>
          <div>
            <p className="text-sm text-slate-500">رصيد الكوينز</p>
            <p className="text-2xl font-bold text-slate-800">
              {loading ? '…' : (balance ?? 0).toLocaleString('ar-EG')}
            </p>
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          الكوينز تُستخدم لأدوات الذكاء الاصطناعي فقط. تصحيح وشرح امتحانات المقررات لا يُخصم منه شيء.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {packages.map((pkg) => (
          <div key={pkg.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-base font-bold text-slate-800">{pkg.name}</p>
            <p className="mt-1 text-sm text-slate-600">{pkg.coins.toLocaleString('ar-EG')} كوين</p>
            <p className="mt-1 text-sm font-semibold text-sky-700">
              {pkg.price_egp.toLocaleString('ar-EG')} {pkg.currency === 'EGP' ? 'ج.م' : pkg.currency}
            </p>
            <button
              onClick={() => buy(pkg)}
              disabled={buying === pkg.id}
              className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
            >
              {buying === pkg.id ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              شراء
            </button>
          </div>
        ))}
        {!loading && packages.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">
            لا توجد باقات منشورة حالياً.
          </p>
        ) : null}
      </div>
    </section>
  );
}
