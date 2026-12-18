'use client';

import { useCallback, useEffect, useState } from 'react';
import { Coins, Loader2, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';

/**
 * «الكوينز» في لوحة الإدارة: الباقات المنشورة، المنح المباشر بكود أو إيميل، وطابور طلبات الشحن
 * التي تحتاج تدخلاً بشرياً. كل منح يكتب صف في سجل الكوينز باسم الأدمن والسبب.
 */

interface AdminPackage {
  id: string; name: string; coins: number; price_egp: number; currency: string;
  audience: string; is_active: boolean; sort_order: number;
}
interface CoinOrder {
  id: string; coins: number; price_egp: number; currency: string; provider: string;
  provider_order_ref: string | null; provider_txn_id: string | null; status: string;
  created_at: string; paid_at: string | null;
  gateway_fee: number | string | null; gateway_fee_vat: number | string | null; gateway_fee_source: string | null;
  user: { name: string | null; email: string | null; role: string } | null;
}

/**
 * A top-up with money behind it: the gateway stamped its transaction id, or the order carries a
 * paid timestamp. It cannot be cancelled — only delivered or refunded — so the reject button is
 * disabled rather than left to fail on the server.
 */
const hasPaymentEvidence = (order: CoinOrder) => !!order.provider_txn_id || !!order.paid_at;

/** The fee the gateway reported, or null while it has not answered. */
function orderFee(order: CoinOrder): { fee: number; vat: number; total: number } | null {
  if (order.gateway_fee_source === null || order.gateway_fee === null) return null;
  const fee = Number(order.gateway_fee);
  const vat = Number(order.gateway_fee_vat ?? 0);
  if (!Number.isFinite(fee) || !Number.isFinite(vat)) return null;
  return { fee, vat, total: Math.round((fee + vat) * 100) / 100 };
}

const STATUS_AR: Record<string, string> = {
  pending: 'بانتظار الدفع',
  awaiting_confirmation: 'بانتظار التأكيد',
  paid: 'مدفوع',
  credited: 'تم الشحن',
  failed: 'فشل',
  cancelled: 'ملغي',
  refunded: 'مسترد',
};

export default function AdminCoinsSection({ preview }: { preview?: { packages: AdminPackage[]; orders: CoinOrder[] } } = {}) {
  const [packages, setPackages] = useState<AdminPackage[]>(preview?.packages ?? []);
  const [orders, setOrders] = useState<CoinOrder[]>(preview?.orders ?? []);
  const [loading, setLoading] = useState(!preview);
  const [busy, setBusy] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', coins: '', price_egp: '', audience: 'both', is_active: false });
  /** Set while editing an existing package, so saving updates instead of inserting a duplicate. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [grant, setGrant] = useState({ identifier: '', delta: '', note: '' });
  const [refs, setRefs] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getCachedAuthHeaders();
      const [pkgRes, ordersRes] = await Promise.all([
        fetch('/api/admin/coins/packages', { headers }),
        fetch('/api/admin/coins/orders', { headers }),
      ]);
      const pkgJson = (await pkgRes.json()) as { packages?: AdminPackage[] };
      const ordersJson = (await ordersRes.json()) as { orders?: CoinOrder[] };
      setPackages(pkgJson.packages ?? []);
      setOrders(ordersJson.orders ?? []);
    } catch {
      toast.error('تعذّر تحميل بيانات الكوينز');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (!preview) void load(); }, [load, preview]);

  async function savePackage() {
    setBusy('package');
    try {
      const res = await fetch('/api/admin/coins/packages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ ...form, ...(editingId ? { id: editingId } : {}), coins: Number(form.coins), price_egp: Number(form.price_egp) }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) { toast.error(json.error ?? 'تعذّر الحفظ'); return; }
      toast.success(editingId ? 'تم تحديث الباقة' : 'تم حفظ الباقة');
      setForm({ name: '', coins: '', price_egp: '', audience: 'both', is_active: false });
      setEditingId(null);
      await load();
    } finally { setBusy(null); }
  }

  async function toggle(pkg: AdminPackage) {
    setBusy(pkg.id);
    try {
      await fetch('/api/admin/coins/packages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ ...pkg, is_active: !pkg.is_active }),
      });
      await load();
    } finally { setBusy(null); }
  }

  function editPackage(pkg: AdminPackage) {
    setEditingId(pkg.id);
    setForm({
      name: pkg.name,
      coins: String(pkg.coins),
      price_egp: String(pkg.price_egp),
      audience: pkg.audience,
      is_active: pkg.is_active,
    });
  }

  async function deletePackage(pkg: AdminPackage) {
    // Never a silent delete: a package a past purchase points at is refused by the API.
    if (!window.confirm(`حذف الباقة «${pkg.name}»؟ لا يمكن التراجع.`)) return;
    setBusy(pkg.id);
    try {
      const res = await fetch('/api/admin/coins/packages', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ id: pkg.id }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) { toast.error(json.error ?? 'تعذّر حذف الباقة'); return; }
      toast.success('تم حذف الباقة');
      if (editingId === pkg.id) { setEditingId(null); setForm({ name: '', coins: '', price_egp: '', audience: 'both', is_active: false }); }
      await load();
    } finally { setBusy(null); }
  }

  async function grantCoins() {
    setBusy('grant');
    try {
      const res = await fetch('/api/admin/coins/grants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ ...grant, delta: Number(grant.delta) }),
      });
      const json = (await res.json()) as { success?: boolean; balance?: number; error?: string };
      if (!res.ok || !json.success) { toast.error(json.error ?? 'تعذّر المنح'); return; }
      toast.success(`تم المنح. الرصيد الآن ${json.balance ?? 0} كوين`);
      setGrant({ identifier: '', delta: '', note: '' });
    } finally { setBusy(null); }
  }

  const canConfirm = (order: CoinOrder) => order.status === 'awaiting_confirmation' || order.status === 'paid';
  /** Provider-backed orders that were never credited can be re-asked, cancelled ones included. */
  const canVerify = (order: CoinOrder) =>
    order.provider !== 'sandbox' && order.provider !== 'manual'
    && order.status !== 'credited' && !!order.provider_order_ref;

  /**
   * Ask the gateway about one order and settle it if it says paid. This is the only way a
   * cancelled-but-paid top-up can still reach its buyer: the amount, the currency and the
   * transaction id all come from the gateway, and the credit is exactly-once.
   */
  async function verifyWithGateway(order: CoinOrder) {
    setBusy(order.id);
    try {
      const res = await fetch(`/api/admin/coins/orders/${order.id}/verify`, {
        method: 'POST',
        headers: { ...(await getCachedAuthHeaders()) },
      });
      const json = (await res.json()) as { success?: boolean; credited?: boolean; balance?: number; error?: string; status?: string };
      if (!res.ok || !json.success) {
        toast.error(json.error ?? `البوابة لم تؤكد الدفع بعد (${json.status ?? 'غير محسوم'})`);
        return;
      }
      toast.success(json.credited === false ? 'الطلب مُسلَّم بالفعل' : `تم تسليم الكوينز. الرصيد الآن ${json.balance ?? 0}`);
      await load();
    } finally { setBusy(null); }
  }

  async function review(order: CoinOrder, action: 'confirm' | 'reject') {
    setBusy(order.id);
    try {
      const res = await fetch(`/api/admin/coins/orders/${order.id}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({
          action,
          note: action === 'reject' ? 'رفض من لوحة الإدارة' : 'تأكيد يدوي',
          payment_reference: refs[order.id] ?? '',
        }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) { toast.error(json.error ?? 'تعذّر تنفيذ الإجراء'); return; }
      await load();
    } finally { setBusy(null); }
  }

  return (
    <section dir="rtl" className="space-y-5">
      <header className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-600">
          <Coins className="h-5 w-5" />
        </span>
        <div>
          <h2 className="text-lg font-bold text-slate-800">الكوينز</h2>
          <p className="text-xs text-slate-500">باقات الشحن، المنح المباشر، وطلبات تحتاج تأكيداً بشرياً.</p>
        </div>
      </header>

      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-700">باقة جديدة</h3>
        <div className="mt-3 grid gap-2 sm:grid-cols-5">
          <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="اسم الباقة" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={form.coins} onChange={(e) => setForm({ ...form, coins: e.target.value })} placeholder="عدد الكوينز" inputMode="numeric" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={form.price_egp} onChange={(e) => setForm({ ...form, price_egp: e.target.value })} placeholder="السعر (ج.م)" inputMode="decimal" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">
            <option value="both">الجميع</option>
            <option value="teacher">المعلمون</option>
            <option value="student">الطلاب</option>
          </select>
          <button onClick={savePackage} disabled={busy === 'package'} className="flex items-center justify-center gap-2 rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">
            {busy === 'package' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />} {editingId ? 'تحديث' : 'حفظ'}
          </button>
          {editingId ? (
            <button
              onClick={() => { setEditingId(null); setForm({ name: '', coins: '', price_egp: '', audience: 'both', is_active: false }); }}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              إلغاء التعديل
            </button>
          ) : null}
        </div>
        <ul className="mt-4 divide-y divide-slate-100">
          {packages.map((pkg) => (
            <li key={pkg.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <span className="font-medium text-slate-700">{pkg.name}</span>
              <span className="text-slate-500">{pkg.coins.toLocaleString('ar-EG')} كوين · {Number(pkg.price_egp).toLocaleString('ar-EG')} ج.م</span>
              <span className={pkg.is_active ? 'text-emerald-600' : 'text-slate-400'}>{pkg.is_active ? 'منشورة' : 'غير منشورة'}</span>
              <span className="flex items-center gap-1">
                <button onClick={() => toggle(pkg)} disabled={busy === pkg.id} className="rounded-lg border border-slate-300 px-2 py-1 text-xs">
                  {pkg.is_active ? 'إيقاف' : 'نشر'}
                </button>
                <button onClick={() => editPackage(pkg)} disabled={busy === pkg.id} aria-label={`تعديل ${pkg.name}`} className="rounded-lg border border-slate-300 px-2 py-1 text-xs">
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button onClick={() => deletePackage(pkg)} disabled={busy === pkg.id} aria-label={`حذف ${pkg.name}`} className="rounded-lg border border-red-200 px-2 py-1 text-xs text-red-600">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </span>
            </li>
          ))}
          {!loading && packages.length === 0 ? <li className="py-3 text-sm text-slate-500">لا توجد باقات بعد.</li> : null}
        </ul>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-700">منح مباشر بكود أو إيميل</h3>
        <div className="mt-3 grid gap-2 sm:grid-cols-4">
          <input value={grant.identifier} onChange={(e) => setGrant({ ...grant, identifier: e.target.value })} placeholder="الإيميل أو كود الطالب/المعلم" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={grant.delta} onChange={(e) => setGrant({ ...grant, delta: e.target.value })} placeholder="عدد الكوينز (سالب للخصم)" inputMode="numeric" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <input value={grant.note} onChange={(e) => setGrant({ ...grant, note: e.target.value })} placeholder="السبب" className="rounded-lg border border-slate-300 px-3 py-2 text-sm" />
          <button onClick={grantCoins} disabled={busy === 'grant'} className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">منح</button>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <h3 className="text-sm font-semibold text-slate-700">طلبات الشحن</h3>
        <ul className="mt-3 divide-y divide-slate-100">
          {orders.map((order) => (
            <li key={order.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="text-slate-700">{order.user?.name ?? '—'} <span className="text-xs text-slate-400">{order.user?.email ?? ''}</span></span>
              <span className="text-slate-500">
                {order.coins.toLocaleString('ar-EG')} كوين · {Number(order.price_egp).toLocaleString('ar-EG')} {order.currency === 'EGP' ? 'ج.م' : order.currency}
                {(() => {
                  const f = orderFee(order);
                  if (!f) return order.status === 'credited' ? <span className="text-[11px] text-amber-600"> · الرسوم لم تُقرأ بعد</span> : null;
                  return (
                    <span className="text-[11px] text-slate-400" title={`رسوم ${f.fee.toLocaleString('ar-EG')} + ض.ق.م ${f.vat.toLocaleString('ar-EG')}`}>
                      {' '}· رسوم {f.total.toLocaleString('ar-EG')} ج.م · صافي {(Number(order.price_egp) - f.total).toLocaleString('ar-EG')} ج.م
                    </span>
                  );
                })()}
              </span>
              <span className="text-xs text-slate-500">
                {STATUS_AR[order.status] ?? order.status}
                {order.provider_txn_id ? <span className="ms-1 text-[11px] text-slate-400" dir="ltr">{order.provider_txn_id}</span> : null}
              </span>
              <span className="flex items-center gap-2">
                {canConfirm(order) ? (
                  <>
                    <input
                      value={refs[order.id] ?? ''}
                      onChange={(e) => setRefs({ ...refs, [order.id]: e.target.value })}
                      placeholder="مرجع الدفع"
                      className="w-32 rounded-lg border border-slate-300 px-2 py-1 text-xs"
                    />
                    <button
                      onClick={() => review(order, 'confirm')}
                      disabled={busy === order.id || (refs[order.id] ?? '').trim().length < 3}
                      className="rounded-lg bg-emerald-600 px-2 py-1 text-xs text-white disabled:opacity-50"
                    >
                      تأكيد
                    </button>
                  </>
                ) : (
                  <span className="text-xs text-slate-400">{order.status === 'credited' ? 'مكتمل' : 'بانتظار الدفع'}</span>
                )}
                {canVerify(order) ? (
                  <button
                    onClick={() => verifyWithGateway(order)}
                    disabled={busy === order.id}
                    title="اسأل البوابة عن هذا الطلب وسلّم الكوينز لو مدفوع"
                    className="rounded-lg border border-sky-300 px-2 py-1 text-xs text-sky-700 disabled:opacity-50"
                  >
                    تحقق من البوابة
                  </button>
                ) : null}
                <button
                  onClick={() => review(order, 'reject')}
                  disabled={busy === order.id || order.status === 'credited' || hasPaymentEvidence(order)}
                  title={hasPaymentEvidence(order) ? 'عليه دفع مسجّل: سلّمه أو ردّه، ولا يمكن إلغاؤه' : undefined}
                  className="rounded-lg border border-rose-300 px-2 py-1 text-xs text-rose-600 disabled:opacity-50"
                >
                  رفض
                </button>
              </span>
            </li>
          ))}
          {!loading && orders.length === 0 ? <li className="py-3 text-sm text-slate-500">لا توجد طلبات.</li> : null}
        </ul>
      </div>
    </section>
  );
}
