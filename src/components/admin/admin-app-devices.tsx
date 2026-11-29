'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Smartphone } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

interface Device {
  device_id: string; first_seen: string; last_seen: string; app_version: string | null; model: string | null;
  os_version: string | null; ip: string | null; country: string | null; region: string | null; city: string | null;
  update_from_version: string | null; notice: string | null; user_id: string | null; user: { full_name?: string; email?: string } | { full_name?: string; email?: string }[] | null;
}

const userName = (u: Device['user']) => (Array.isArray(u) ? u[0]?.full_name : u?.full_name) || '';
const userEmail = (u: Device['user']) => (Array.isArray(u) ? u[0]?.email : u?.email) || '';
const place = (d: Device) => [d.city, d.region, d.country].filter(Boolean).join(', ');
const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return `${m} د`;
  if (m < 1440) return `${Math.round(m / 60)} س`;
  return `${Math.round(m / 1440)} يوم`;
};

/** Dashboard card: number of installed apps (anonymous devices). Click: device list with filters and group actions. */
export default function AdminAppDevices() {
  const [data, setData] = useState<{ total: number; active24h: number; devices: Device[] } | null>(null);
  const [open, setOpen] = useState(false);
  const [fModel, setFModel] = useState<string[]>([]);
  const [fOs, setFOs] = useState<string[]>([]);
  const [fVersion, setFVersion] = useState<string[]>([]);
  const [fRegion, setFRegion] = useState<string[]>([]);
  const [fStatus, setFStatus] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState('');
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

  const devices = data?.devices ?? [];
  const status = (d: Device) => [d.update_from_version && d.update_from_version === d.app_version ? 'تحديث مطلوب' : null, d.notice ? 'إشعار' : null].filter(Boolean) as string[];
  const opts = (f: (d: Device) => string | null) => [...new Set(devices.map(f).filter(Boolean) as string[])].sort();
  const ok = (sel: string[], v: string | null) => sel.length === 0 || (v !== null && sel.includes(v));
  const shown = devices.filter((d) =>
    ok(fModel, d.model) && ok(fOs, d.os_version) && ok(fVersion, d.app_version) && ok(fRegion, d.region || d.country) &&
    (fStatus.length === 0 || (status(d).length ? status(d) : ['عادي']).some((x) => fStatus.includes(x))) &&
    (!q || `${d.device_id} ${d.ip} ${userName(d.user)} ${d.model}`.toLowerCase().includes(q.toLowerCase())));

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = shown.length > 0 && shown.every((d) => picked.has(d.device_id));
  const act = async (action: string, ids: string[], extra?: Record<string, unknown>) => {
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
  const chosen = [...picked];
  const banAccount = async (d: Device) => {
    if (!d.user_id) return;
    if (!window.confirm(`حظر حساب ${userName(d.user) || userEmail(d.user)} نهائياً من المنصة؟`)) return;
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
        <StatCard icon={<Smartphone className="h-5 w-5" />} label="تطبيق أندرويد (أجهزة)" value={data ? data.total : '—'} color="ocean" />
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] w-[95vw] overflow-y-auto sm:max-w-5xl" dir="rtl">
          <DialogHeader>
            <DialogTitle>
              أجهزة التطبيق: {data?.total ?? 0} جهاز، نشط خلال 24 ساعة: {data?.active24h ?? 0}
            </DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            كل جهاز يُسجَّل مرة عند فتح التطبيق (بدون تسجيل دخول). الإجراءات على المجموعة المفلترة: طلب تحديث أو إشعار. لحظر شخص، استخدم زر "حظر الحساب" في صف الجهاز. المنطقة تقريبية من الـ IP.
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {([['الموديل', fModel, setFModel, opts((d) => d.model)], ['أندرويد', fOs, setFOs, opts((d) => d.os_version)],
              ['الإصدار', fVersion, setFVersion, opts((d) => d.app_version)], ['المنطقة', fRegion, setFRegion, opts((d) => d.region || d.country)],
              ['الحالة', fStatus, setFStatus, ['عادي', 'تحديث مطلوب', 'إشعار']]] as [string, string[], (v: string[]) => void, string[]][]).map(([label, sel, set, list]) => (
              <details key={label} className="relative">
                <summary className="flex h-9 cursor-pointer items-center justify-between rounded-md border bg-background px-2 text-sm">
                  {label}{sel.length ? ` (${sel.length})` : ': الكل'}
                </summary>
                <div className="absolute z-10 mt-1 max-h-56 w-full min-w-40 overflow-y-auto rounded-md border bg-popover p-2 text-sm shadow-md">
                  {list.length === 0 && <div className="text-muted-foreground">لا توجد قيم</div>}
                  {list.map((o) => (
                    <label key={o} className="flex items-center gap-2 py-0.5" dir="ltr">
                      <input type="checkbox" checked={sel.includes(o)} onChange={() => { set(sel.includes(o) ? sel.filter((x) => x !== o) : [...sel, o]); setPicked(new Set()); }} />
                      {o}
                    </label>
                  ))}
                  {sel.length > 0 && <button className="mt-1 text-xs text-primary" onClick={() => { set([]); setPicked(new Set()); }}>مسح</button>}
                </div>
              </details>
            ))}
            <Input placeholder="بحث (IP، اسم، موديل)" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={allShown} onChange={() => setPicked(allShown ? new Set() : new Set(shown.map((d) => d.device_id)))} />
              تحديد الكل ({shown.length})
            </label>
            <span className="text-muted-foreground">المحدد: {chosen.length}</span>
            <Button size="sm" variant="outline" disabled={busy || !chosen.length} onClick={() => act('force_update', chosen)}>طلب تحديث</Button>
            <Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => act('clear_update', chosen)}>إلغاء طلب التحديث</Button>
          </div>
          <div className="flex gap-2">
            <Input placeholder="نص إشعار داخل التطبيق للمحدد" value={notice} onChange={(e) => setNotice(e.target.value)} maxLength={500} />
            <Button size="sm" disabled={busy || !chosen.length || !notice.trim()} onClick={async () => { await act('notice', chosen, { notice }); setNotice(''); }}>إرسال إشعار</Button>
            <Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => act('clear_notice', chosen)}>مسح</Button>
          </div>
          {msg && <p className="text-xs text-emerald-600">{msg}</p>}
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/50 text-start">
                <tr>{['', 'الجهاز', 'الإصدار', 'أندرويد', 'المنطقة', 'IP', 'المستخدم', 'آخر ظهور', 'الحالة', ''].map((h) => <th key={h} className="p-2 text-start font-medium">{h}</th>)}</tr>
              </thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.device_id} className="border-t">
                    <td className="p-2"><input type="checkbox" checked={picked.has(d.device_id)} onChange={() => toggle(d.device_id)} /></td>
                    <td className="p-2" dir="ltr">{d.model || '—'}<div className="text-[10px] text-muted-foreground">{d.device_id.slice(0, 8)}</div></td>
                    <td className="p-2" dir="ltr">{d.app_version || '—'}</td>
                    <td className="p-2" dir="ltr">{d.os_version || '—'}</td>
                    <td className="p-2">{place(d) || '—'}</td>
                    <td className="p-2" dir="ltr">{d.ip || '—'}</td>
                    <td className="p-2">{userName(d.user) || '—'}<div className="text-[10px] text-muted-foreground" dir="ltr">{userEmail(d.user)}</div></td>
                    <td className="p-2">{ago(d.last_seen)}</td>
                    <td className="p-2">{status(d).join('، ') || 'عادي'}</td>
                    <td className="p-2">{d.user_id && <Button size="sm" variant="destructive" disabled={busy} onClick={() => banAccount(d)}>حظر الحساب</Button>}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={10} className="p-4 text-center text-muted-foreground">لا توجد أجهزة</td></tr>}
              </tbody>
            </table>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
