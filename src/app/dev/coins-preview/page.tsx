import { notFound } from 'next/navigation';
import CoinsSection from '@/components/shared/coins-section';
import AdminCoinsSection from '@/components/admin/admin-coins-section';

/**
 * Local visual check for the Coins UI with fixture data. Development only: it 404s anywhere else,
 * so it can never be reached on a deployed build.
 */
export default function CoinsPreviewPage() {
  if (process.env.NODE_ENV === 'production') notFound();

  const packages = [
    { id: 'p1', name: 'باقة ١٠٠ كوين', coins: 100, price_egp: 10, currency: 'EGP', sort_order: 10, audience: 'both', is_active: true },
    { id: 'p2', name: 'باقة ١٠٠٠ كوين', coins: 1000, price_egp: 100, currency: 'EGP', sort_order: 20, audience: 'both', is_active: true },
  ];

  const orders = [
    {
      id: 'o1', coins: 1000, price_egp: 100, currency: 'EGP', provider: 'sandbox',
      provider_order_ref: 'coin_demo', provider_txn_id: null, status: 'pending', created_at: '2026-12-15T12:00:00Z', paid_at: null,
      gateway_fee: null, gateway_fee_vat: null, gateway_fee_source: null,
      user: { name: 'طالب اختبار', email: 'qa.student@example.com', role: 'student' },
    },
    {
      id: 'o2', coins: 100, price_egp: 10, currency: 'EGP', provider: 'sandbox',
      provider_order_ref: 'coin_demo2', provider_txn_id: null, status: 'credited', created_at: '2026-12-15T11:00:00Z', paid_at: null,
      gateway_fee: null, gateway_fee_vat: null, gateway_fee_source: null,
      user: { name: 'معلم اختبار', email: 'qa.teacher@example.com', role: 'teacher' },
    },
  ];

  return (
    <main dir="rtl" className="mx-auto max-w-4xl space-y-8 bg-slate-50 p-6">
      <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        <p className="font-semibold">معاينة محلية ببيانات تجريبية</p>
        <p className="mt-1 text-xs leading-5">
          هذه الصفحة تُعرض من نسخة التطوير فقط، بلا قاعدة بيانات وبلا بوابة دفع. لا يوجد أي دفع حقيقي،
          والأرقام والباقات هنا أمثلة للعرض وليست أسعاراً منشورة.
        </p>
      </div>
      <h1 className="text-xl font-bold text-slate-800">واجهة الكوينز — معاينة</h1>
      <CoinsSection preview={{ balance: 240, packages }} />
      <AdminCoinsSection preview={{ packages: packages.map((p) => ({ ...p, audience: p.audience, is_active: p.is_active })), orders }} />
    </main>
  );
}
