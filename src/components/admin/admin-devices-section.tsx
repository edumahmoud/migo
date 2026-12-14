'use client';

/**
 * الأجهزة — the device table that used to live inside «التنزيلات».
 *
 * It was removed in 74052dd (13 Dec 2026, "التنزيلات is cards only") together with its per-device
 * block/notice actions, and the component that draws it — admin-app-devices.tsx — survived in the
 * tree unused. This section puts that same view back, with its filter set intact, wired to the real
 * table (app_devices) through the API that already lists it and already accepts the actions.
 *
 * The filters all read columns that still exist on app_devices: manufacturer/model (grouped by
 * brand), os_version, app_version, region (region, falling back to country), and status
 * (blocked / update requested / notice). Nothing had to be dropped.
 */

import { useCallback, useEffect, useState } from 'react';
import { Smartphone, Globe, Apple, Clock } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import { AppDevicesView, type Device } from '@/components/admin/admin-app-devices';

const token = async () => (await supabase.auth.getSession()).data.session?.access_token || '';

interface ApkPayload {
  total: number;
  active24h: number;
  devices: Device[];
}

export default function AdminDevicesSection() {
  const [apk, setApk] = useState<ApkPayload | null>(null);
  const [pwa, setPwa] = useState<{ total: number; active24: number; ios: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    try {
      const t = await token();
      if (!t) return;
      const h = { Authorization: `Bearer ${t}` };
      const [a, d] = await Promise.all([
        fetch('/api/admin/app-devices', { headers: h }).then((r) => r.json()).catch(() => null),
        fetch('/api/admin/downloads', { headers: h }).then((r) => r.json()).catch(() => null),
      ]);
      if (a?.success) setApk({ total: a.total ?? 0, active24h: a.active24h ?? 0, devices: a.devices ?? [] });
      if (d?.success) setPwa(d.pwa ?? null);
    } catch { /* keep what we have */ }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const onAction = async (action: string, ids: string[], extra?: Record<string, unknown>) => {
    if (ids.length === 0) return;
    setBusy(true); setMsg('');
    try {
      const r = await fetch('/api/admin/app-devices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await token()}` },
        body: JSON.stringify({ deviceIds: ids, action, ...extra }),
      });
      const j = await r.json();
      setMsg(!j?.success ? 'فشل التنفيذ'
        : action === 'notice' ? `إشعار نظام أُرسل إلى ${j.pushed} جهاز${j.inApp ? `، و${j.inApp} جهاز سيراه داخل التطبيق عند الفتح (${j.noToken} منها بلا رمز إشعارات)` : ''}`
        : action === 'force_update' ? `تم طلب التحديث على ${ids.length} جهاز، وأُرسل إشعار نظام إلى ${j.pushed ?? 0} منها`
        : action === 'block' ? `تم حظر ${ids.length} جهاز`
        : action === 'unblock' ? `تم فك حظر ${ids.length} جهاز`
        : `تم التنفيذ على ${ids.length} جهاز`);
      await load();
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard label="أجهزة التطبيق (APK)" value={apk?.total ?? '—'} icon={<Smartphone className="h-5 w-5" />} />
        <StatCard label="فتحت التطبيق في آخر ٢٤ ساعة" value={apk?.active24h ?? '—'} icon={<Clock className="h-5 w-5" />} />
        <StatCard label="تثبيتات الويب (PWA و iOS)" value={pwa ? pwa.total + pwa.ios : '—'} icon={<Globe className="h-5 w-5" />} footnote={pwa ? `منها iOS ${pwa.ios}` : undefined} />
      </div>

      {msg && (
        <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-foreground">{msg}</div>
      )}

      <AppDevicesView data={apk} busy={busy} msg={msg} onAction={onAction} />

      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Apple className="h-4 w-4" />
        تثبيتات الويب و iOS تُعدّ في «التنزيلات»؛ لا تُحظر من هنا لأن جدول تثبيتات الويب لا يحمل حالة حظر.
      </div>
    </div>
  );
}
