import { notFound } from 'next/navigation';
import CoinsSection from '@/components/shared/coins-section';
import AdminCoinsSection from '@/components/admin/admin-coins-section';
import SidebarHarness from './sidebar-harness';

/**
 * Local visual check for the Coins *navigation* — the real sidebar and the real section, with
 * fixture data. Development only: it 404s anywhere else, so it can never be reached on a deployed
 * build.
 *
 * `?view=student` (default), `?view=teacher`, `?view=admin`. The sidebar here is the app's own
 * component; only the data behind the coin page is fixture data, because this machine has no test
 * account to sign in with.
 */
export default async function CoinsNavPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string }>;
}) {
  if (process.env.NODE_ENV === 'production') notFound();
  const { view } = await searchParams;
  const which = view === 'teacher' || view === 'admin' ? view : 'student';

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
    <main dir="rtl" className="min-h-screen bg-slate-50">
      <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">
        معاينة محلية: القائمة الجانبية والمحتوى مكوّنات التطبيق الحقيقية، والبيانات تجريبية — بلا قاعدة بيانات وبلا بوابة دفع.
      </div>
      <div className="flex">
        <SidebarHarness role={which === 'teacher' ? 'teacher' : 'student'} />
        <div className="min-w-0 flex-1 p-4 sm:p-6 sm:pr-[300px]">
          {which === 'admin' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-1">
                <span className="rounded-lg px-3 py-1.5 text-xs font-bold text-muted-foreground sm:text-sm">منح مقرر لطالب</span>
                <span className="rounded-lg px-3 py-1.5 text-xs font-bold text-muted-foreground sm:text-sm">طلبات المعلمين</span>
                <span className="rounded-lg px-3 py-1.5 text-xs font-bold text-muted-foreground sm:text-sm">طلبات التفعيل المدفوعة</span>
                <span className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-bold text-white sm:text-sm">الكوينز</span>
              </div>
              <AdminCoinsSection preview={{ packages: packages.map((p) => ({ ...p, audience: p.audience, is_active: p.is_active })), orders }} />
            </div>
          ) : (
            <CoinsSection preview={{ balance: 240, packages }} />
          )}
        </div>
      </div>
    </main>
  );
}
