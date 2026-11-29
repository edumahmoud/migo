'use client';

import { useCallback, useEffect, useState } from 'react';
import { Smartphone, Search, Send, RefreshCw, Ban, X, ChevronDown } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface Device {
  device_id: string; first_seen: string; last_seen: string; app_version: string | null; model: string | null;
  os_version: string | null; manufacturer?: string | null; sdk_int?: number | null; ip: string | null; country: string | null; region: string | null; city: string | null;
  update_from_version: string | null; notice: string | null; user_id: string | null;
  user: { full_name?: string; email?: string } | { full_name?: string; email?: string }[] | null;
}

const one = <T,>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : v ?? undefined);
const userName = (d: Device) => one(d.user)?.full_name || '';
const userEmail = (d: Device) => one(d.user)?.email || '';
const hwName = (d: Device) => [d.manufacturer, d.model].filter(Boolean).join(' ') || '';
const osName = (d: Device) => (d.os_version ? `${d.os_version}${d.sdk_int ? ` (API ${d.sdk_int})` : ''}` : '');
const place = (d: Device) => [d.city, d.region, d.country].filter(Boolean).join('، ');
const regionKey = (d: Device) => d.region || d.country || null;
const needsUpdate = (d: Device) => !!d.update_from_version && d.update_from_version === d.app_version;
const statusOf = (d: Device): string[] => {
  const s: string[] = [];
  if (needsUpdate(d)) s.push('تحديث مطلوب');
  if (d.notice) s.push('عليه إشعار');
  return s.length ? s : ['عادي'];
};
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'الآن';
  if (m < 60) return `منذ ${m} دقيقة`;
  if (m < 1440) return `منذ ${Math.round(m / 60)} ساعة`;
  return `منذ ${Math.round(m / 1440)} يوم`;
};

const STATUS_STYLE: Record<string, string> = {
  'عادي': 'bg-muted text-muted-foreground',
  'تحديث مطلوب': 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200',
  'عليه إشعار': 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200',
};

function StatusBadges({ d }: { d: Device }) {
  return (
    <div className="flex flex-wrap gap-1">
      {statusOf(d).map((s) => (
        <span key={s} className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[s]}`}>{s}</span>
      ))}
    </div>
  );
}

/** Excel-style multi-select filter: a button that opens a checklist. */
function MultiFilter({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <details className="group relative">
      <summary className="flex h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-lg border bg-background px-3 text-sm hover:bg-muted/50">
        <span className="truncate">
          <span className="text-muted-foreground">{label}</span>
          <span className="ms-1.5 font-medium">{value.length ? `${value.length} محدد` : 'الكل'}</span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute inset-x-0 z-20 mt-1 max-h-60 min-w-44 overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-lg">
        {options.length === 0 && <div className="p-2 text-xs text-muted-foreground">لا توجد قيم</div>}
        {options.map((o) => (
          <label key={o} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted" dir="ltr">
            <input type="checkbox" className="h-4 w-4" checked={value.includes(o)} onChange={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])} />
            <span className="truncate">{o}</span>
          </label>
        ))}
        {value.length > 0 && (
          <button className="mt-1 w-full rounded-md p-1.5 text-center text-xs text-primary hover:bg-muted" onClick={() => onChange([])}>مسح هذا الفلتر</button>
        )}
      </div>
    </details>
  );
}

export interface AppDevicesViewProps {
  data: { total: number; active24h: number; devices: Device[] } | null;
  busy: boolean;
  msg: string;
  onAction: (action: string, ids: string[], extra?: Record<string, unknown>) => Promise<void> | void;
  onBan: (d: Device) => void;
}

/** The device list: filters, selection bar with actions, and the table (cards on small screens). */
export function AppDevicesView({ data, busy, msg, onAction, onBan }: AppDevicesViewProps) {
  const [fModel, setFModel] = useState<string[]>([]);
  const [fOs, setFOs] = useState<string[]>([]);
  const [fVersion, setFVersion] = useState<string[]>([]);
  const [fRegion, setFRegion] = useState<string[]>([]);
  const [fStatus, setFStatus] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [showNotice, setShowNotice] = useState(false);
  const [notice, setNotice] = useState('');

  const devices = data?.devices ?? [];
  const opts = (f: (d: Device) => string | null) => [...new Set(devices.map(f).filter(Boolean) as string[])].sort();
  const ok = (sel: string[], v: string | null) => sel.length === 0 || (v !== null && sel.includes(v));
  const shown = devices.filter((d) =>
    ok(fModel, hwName(d) || null) && ok(fOs, d.os_version) && ok(fVersion, d.app_version) && ok(fRegion, regionKey(d)) &&
    (fStatus.length === 0 || statusOf(d).some((x) => fStatus.includes(x))) &&
    (!q || `${d.device_id} ${d.ip} ${userName(d)} ${userEmail(d)} ${hwName(d)}`.toLowerCase().includes(q.toLowerCase())));
  const hasFilter = fModel.length + fOs.length + fVersion.length + fRegion.length + fStatus.length > 0 || !!q;
  const clearFilters = () => { setFModel([]); setFOs([]); setFVersion([]); setFRegion([]); setFStatus([]); setQ(''); setPicked(new Set()); };
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPicked(new Set()); };

  const chosen = [...picked].filter((id) => devices.some((d) => d.device_id === id));
  const allShown = shown.length > 0 && shown.every((d) => picked.has(d.device_id));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleAll = () => setPicked(allShown ? new Set() : new Set(shown.map((d) => d.device_id)));

  return (
    <div className="space-y-5">
      {/* Summary */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-xl border bg-muted/30 p-3">
          <div className="text-xs text-muted-foreground">إجمالي الأجهزة المسجّلة</div>
          <div className="text-2xl font-bold">{data?.total ?? 0}</div>
        </div>
        <div className="rounded-xl border bg-muted/30 p-3">
          <div className="text-xs text-muted-foreground">فتحت التطبيق خلال آخر 24 ساعة</div>
          <div className="text-2xl font-bold">{data?.active24h ?? 0}</div>
        </div>
      </div>

      {/* 1. Filters */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">1. اختر الأجهزة</h3>
          {hasFilter && <button className="text-xs text-primary hover:underline" onClick={clearFilters}>مسح كل الفلاتر</button>}
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          <MultiFilter label="الموديل:" options={opts(hwName)} value={fModel} onChange={reset(setFModel)} />
          <MultiFilter label="أندرويد:" options={opts((d) => d.os_version)} value={fOs} onChange={reset(setFOs)} />
          <MultiFilter label="إصدار التطبيق:" options={opts((d) => d.app_version)} value={fVersion} onChange={reset(setFVersion)} />
          <MultiFilter label="المنطقة:" options={opts(regionKey)} value={fRegion} onChange={reset(setFRegion)} />
          <MultiFilter label="الحالة:" options={['عادي', 'تحديث مطلوب', 'عليه إشعار']} value={fStatus} onChange={reset(setFStatus)} />
          <div className="relative">
            <Search className="pointer-events-none absolute start-3 top-3 h-4 w-4 text-muted-foreground" />
            <Input className="h-10 ps-9" placeholder="بحث بالاسم أو IP أو الموديل" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">اختر قيمة أو أكثر في كل فلتر. المنطقة تقريبية وتُحسب من عنوان الـ IP.</p>
      </section>

      {/* 2. Actions */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">2. نفّذ إجراء على المحدد</h3>
        <div className={`rounded-xl border p-3 ${chosen.length ? 'border-primary/40 bg-primary/5' : 'bg-muted/30'}`}>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="h-4 w-4" checked={allShown} onChange={toggleAll} />
              تحديد كل المعروض ({shown.length})
            </label>
            <span className="text-sm font-medium">{chosen.length ? `المحدد: ${chosen.length} جهاز` : 'لم تحدد أي جهاز بعد'}</span>
            <div className="ms-auto flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || !chosen.length} onClick={() => setShowNotice((v) => !v)}>
                <Send className="me-1.5 h-4 w-4" />إرسال إشعار
              </Button>
              <Button size="sm" variant="outline" disabled={busy || !chosen.length} onClick={() => onAction('force_update', chosen)}>
                <RefreshCw className="me-1.5 h-4 w-4" />طلب تحديث
              </Button>
              <Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => { onAction('clear_update', chosen); onAction('clear_notice', chosen); }}>
                <X className="me-1.5 h-4 w-4" />إلغاء الإجراءات
              </Button>
            </div>
          </div>
          {showNotice && chosen.length > 0 && (
            <div className="mt-3 space-y-2 border-t pt-3">
              <label className="text-xs text-muted-foreground">نص الإشعار (يظهر داخل التطبيق ويختفي بعد ضغط «حسناً»)</label>
              <textarea
                className="min-h-20 w-full rounded-lg border bg-background p-2 text-sm"
                maxLength={500}
                placeholder="اكتب رسالتك هنا"
                value={notice}
                onChange={(e) => setNotice(e.target.value)}
              />
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={() => { setShowNotice(false); setNotice(''); }}>إلغاء</Button>
                <Button size="sm" disabled={busy || !notice.trim()} onClick={async () => { await onAction('notice', chosen, { notice }); setNotice(''); setShowNotice(false); }}>
                  إرسال إلى {chosen.length} جهاز
                </Button>
              </div>
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            «طلب تحديث» يعرض للمستخدم شاشة تحديث إجبارية حتى يحدّث التطبيق. لحظر شخص بالكامل استخدم «حظر الحساب» في صف الجهاز.
          </p>
        </div>
        {msg && <p className="rounded-lg bg-emerald-50 p-2 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">{msg}</p>}
      </section>

      {/* 3. List */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">3. الأجهزة ({shown.length}{shown.length !== devices.length ? ` من ${devices.length}` : ''})</h3>

        {/* Desktop table */}
        <div className="hidden overflow-x-auto rounded-xl border md:block">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="w-10 p-3" />
                {['الجهاز', 'الإصدار', 'أندرويد', 'المنطقة', 'المستخدم', 'آخر ظهور', 'الحالة', ''].map((h, i) => <th key={i} className="p-3 text-start font-medium">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.device_id} className={`border-t align-top ${picked.has(d.device_id) ? 'bg-primary/5' : ''}`}>
                  <td className="p-3"><input type="checkbox" className="h-4 w-4" checked={picked.has(d.device_id)} onChange={() => toggle(d.device_id)} /></td>
                  <td className="whitespace-nowrap p-3" dir="ltr"><div className="font-medium">{hwName(d) || 'غير معروف'}</div><div className="text-[11px] text-muted-foreground">{d.device_id.slice(0, 8)}</div></td>
                  <td className="whitespace-nowrap p-3" dir="ltr">{d.app_version || '—'}</td>
                  <td className="whitespace-nowrap p-3" dir="ltr">{osName(d) || '—'}</td>
                  <td className="p-3"><div>{place(d) || '—'}</div><div className="text-[11px] text-muted-foreground" dir="ltr">{d.ip}</div></td>
                  <td className="p-3">{userName(d) ? <><div>{userName(d)}</div><div className="text-[11px] text-muted-foreground" dir="ltr">{userEmail(d)}</div></> : <span className="text-muted-foreground">لم يسجّل دخول</span>}</td>
                  <td className="whitespace-nowrap p-3" title={new Date(d.last_seen).toLocaleString('ar-EG')}>{ago(d.last_seen)}</td>
                  <td className="p-3"><StatusBadges d={d} /></td>
                  <td className="p-3">
                    {d.user_id && (
                      <Button size="sm" variant="outline" className="text-destructive" disabled={busy} onClick={() => onBan(d)}>
                        <Ban className="me-1.5 h-4 w-4" />حظر الحساب
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile cards */}
        <div className="space-y-2 md:hidden">
          {shown.map((d) => (
            <div key={d.device_id} className={`rounded-xl border p-3 ${picked.has(d.device_id) ? 'border-primary/50 bg-primary/5' : ''}`}>
              <div className="flex items-start gap-3">
                <input type="checkbox" className="mt-1 h-5 w-5" checked={picked.has(d.device_id)} onChange={() => toggle(d.device_id)} />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium" dir="ltr">{hwName(d) || 'غير معروف'}</div>
                    <StatusBadges d={d} />
                  </div>
                  <div className="text-xs text-muted-foreground">إصدار {d.app_version || '—'} · أندرويد {osName(d) || '—'} · {ago(d.last_seen)}</div>
                  <div className="text-xs">{place(d) || '—'} <span className="text-muted-foreground" dir="ltr">({d.ip})</span></div>
                  <div className="text-xs">{userName(d) ? `${userName(d)} · ${userEmail(d)}` : <span className="text-muted-foreground">لم يسجّل دخول</span>}</div>
                  {d.user_id && (
                    <Button size="sm" variant="outline" className="mt-1 text-destructive" disabled={busy} onClick={() => onBan(d)}>
                      <Ban className="me-1.5 h-4 w-4" />حظر الحساب
                    </Button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
        {shown.length === 0 && <div className="rounded-xl border p-8 text-center text-sm text-muted-foreground">لا توجد أجهزة مطابقة</div>}
      </section>
    </div>
  );
}

/** Dashboard card: number of installed apps (anonymous devices). Click: device list with filters and actions. */
/** Modal shell: sticky header with a large, high-contrast close button that never scrolls away. */
export function AppDevicesDialog({ open, onOpenChange, children }: { open: boolean; onOpenChange: (o: boolean) => void; children: React.ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} className="max-h-[92vh] w-[96vw] overflow-y-auto p-0 sm:max-w-5xl" dir="rtl">
        <div className="sticky top-0 z-20 flex items-start justify-between gap-3 border-b bg-background px-4 py-3 sm:px-6">
          <DialogHeader className="min-w-0 flex-1 text-start">
            <DialogTitle>أجهزة التطبيق</DialogTitle>
            <DialogDescription>كل هاتف فتح تطبيق أندرويد يظهر هنا مرة واحدة، حتى بدون تسجيل دخول.</DialogDescription>
          </DialogHeader>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label="إغلاق"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border bg-muted text-foreground shadow-sm transition-colors hover:bg-accent focus:outline-none focus:ring-2 focus:ring-ring"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="p-4 sm:p-6">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

export default function AdminAppDevices() {
  const [data, setData] = useState<{ total: number; active24h: number; devices: Device[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const token = useCallback(async () => (await supabase.auth.getSession()).data.session?.access_token || '', []);
  const load = useCallback(async () => {
    try {
      const t = await token();
      if (!t) return;
      const r = await fetch('/api/admin/app-devices', { headers: { Authorization: `Bearer ${t}` } });
      const j = await r.json();
      if (j?.success) setData({ total: j.total, active24h: j.active24h, devices: j.devices });
    } catch { /* card shows a dash */ }
  }, [token]);
  useEffect(() => { load(); }, [load]);

  const onAction = async (action: string, ids: string[], extra?: Record<string, unknown>) => {
    if (ids.length === 0) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/admin/app-devices', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ deviceIds: ids, action, ...extra }),
      });
      const j = await r.json();
      setMsg(j?.success ? `تم التنفيذ على ${ids.length} جهاز` : 'فشل التنفيذ');
      await load();
    } finally { setBusy(false); }
  };
  const onBan = async (d: Device) => {
    if (!d.user_id) return;
    const who = one(d.user)?.full_name || one(d.user)?.email || 'هذا المستخدم';
    if (!window.confirm(`حظر حساب ${who} نهائياً من المنصة؟`)) return;
    const reason = window.prompt('سبب الحظر (اختياري)') || undefined;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/admin/ban-user', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ userId: d.user_id, reason }),
      });
      const j = await r.json();
      setMsg(j?.success ? 'تم حظر الحساب' : 'فشل حظر الحساب');
    } finally { setBusy(false); }
  };

  return (
    <>
      <div className="cursor-pointer" onClick={() => setOpen(true)}>
        <StatCard icon={<Smartphone className="h-5 w-5" />} label="التطبيق (أندرويد)" value={data ? data.total : '—'} color="ocean" />
      </div>
      <AppDevicesDialog open={open} onOpenChange={setOpen}>
        <AppDevicesView data={data} busy={busy} msg={msg} onAction={onAction} onBan={onBan} />
      </AppDevicesDialog>
    </>
  );
}
