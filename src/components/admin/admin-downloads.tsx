'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download as DownloadIcon, Search, Smartphone, Globe, Apple, Info, Clock } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import Sparkline from '@/components/shared/sparkline';
import { cumulativeByMonth } from '@/lib/series';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AppDevicesView, MultiFilter, one, ago, type Device } from '@/components/admin/admin-app-devices';
import { SortTh } from '@/components/ui/sort-th';
import { sortRows, type SortDir } from '@/lib/ui/sort';

interface PeriodCounts {
  apkClicks: number;
  apkBySource: { site: number; app: number };
  devicesOpened: number;
  pwaInstalls: number;
  pwaIos: number;
}
interface Counters {
  apk: { clicks: number; clicks24: number; installs: number; installs24: number; bySource?: { site: number; app: number } };
  /** The window the period figures below cover, and the figures themselves. */
  days?: number;
  period?: PeriodCounts;
  pwa: { total: number; active24: number; ios: number };
  /** Creation dates behind each counter, for the trend line inside each card. */
  series?: { clicks: string[]; installs: string[]; pwa: string[]; pwaIos: string[] };
}
interface PwaRow {
  install_id: string; first_seen: string; last_seen: string; launches: number; os: string | null; browser: string | null;
  ip: string | null; country: string | null; region: string | null; city: string | null; user_id: string | null;
  user: { full_name?: string; email?: string } | { full_name?: string; email?: string }[] | null;
}
type Tab = 'all' | 'apk' | 'ios' | 'pwa';

const token = async () => (await supabase.auth.getSession()).data.session?.access_token || '';

/** The window the cards follow. 0 is «منذ البداية», the only way to ask for the all-time figure. */
const PERIODS: Array<{ days: number; label: string }> = [
  { days: 7, label: '٧ أيام' },
  { days: 30, label: '٣٠ يومًا' },
  { days: 90, label: '٩٠ يومًا' },
  { days: 0, label: 'منذ البداية' },
];
const place = (r: { city?: string | null; region?: string | null; country?: string | null }) => [r.city, r.region, r.country].filter(Boolean).join('، ');

/** Dashboard card: total installs (Android apps + web apps). Click opens the downloads section. */
export function DownloadsStatCard({ onOpen }: { onOpen: () => void }) {
  const [c, setC] = useState<Counters | null>(null);
  useEffect(() => {
    (async () => {
      try {
        const t = await token();
        if (!t) return;
        const r = await fetch('/api/admin/downloads?summary=1', { headers: { Authorization: `Bearer ${t}` } });
        const j = await r.json();
        if (j?.success) setC(j);
      } catch { /* card shows a dash */ }
    })();
  }, []);
  return (
    <div className="cursor-pointer" onClick={onOpen}>
      <StatCard
        icon={<DownloadIcon className="h-5 w-5" />}
        label="التنزيلات"
        value={c ? c.apk.installs + c.pwa.total : '—'}
        color="ocean"
        sparkline={<Sparkline values={c?.series ? cumulativeByMonth([...c.series.installs, ...c.series.pwa]) : []} />}
      />
    </div>
  );
}

export default function AdminDownloads() {
  const [tab, setTab] = useState<Tab>('apk');
  const [days, setDays] = useState(30);
  const [apk, setApk] = useState<{ total: number; active24h: number; devices: Device[] } | null>(null);
  const [counters, setCounters] = useState<Counters | null>(null);
  const [pwa, setPwa] = useState<PwaRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [fKind, setFKind] = useState<string[]>([]);
  const [fOs, setFOs] = useState<string[]>([]);
  const [fRegion, setFRegion] = useState<string[]>([]);
  const [q, setQ] = useState('');

  const load = useCallback(async () => {
    try {
      const t = await token();
      if (!t) return;
      const h = { Authorization: `Bearer ${t}` };
      const [a, d] = await Promise.all([
        fetch('/api/admin/app-devices', { headers: h }).then((r) => r.json()),
        fetch(`/api/admin/downloads?days=${days}`, { headers: h }).then((r) => r.json()),
      ]);
      if (a?.success) setApk({ total: a.total, active24h: a.active24h, devices: a.devices });
      if (d?.success) { setCounters({ apk: d.apk, pwa: d.pwa, series: d.series, days: d.days, period: d.period }); setPwa(d.pwaRows ?? []); }
    } catch { /* keep what we have */ }
  }, [days]);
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
      setMsg(!j?.success ? 'فشل التنفيذ'
        : action === 'notice' ? `إشعار نظام أُرسل إلى ${j.pushed} جهاز${j.inApp ? `، و${j.inApp} جهاز سيراه داخل التطبيق عند الفتح (${j.noToken} منها بلا رمز إشعارات)` : ''}`
        : action === 'force_update' ? `تم طلب التحديث على ${ids.length} جهاز، وأُرسل إشعار نظام إلى ${j.pushed ?? 0} منها`
        : action === 'block' ? `تم حظر ${ids.length} جهاز`
        : action === 'unblock' ? `تم فك حظر ${ids.length} جهاز`
        : `تم التنفيذ على ${ids.length} جهاز`);
      await load();
    } finally { setBusy(false); }
  };
  // One flat list for the "all" tab: an Android app row is type APK, a web app row is type PWA (iOS is the OS column).
  const rows = useMemo(() => {
    const a = (apk?.devices ?? []).map((d) => ({
      key: 'a' + d.device_id, kind: 'APK', os: 'Android',
      name: [d.manufacturer, d.model].filter(Boolean).join(' ') || '—',
      detail: d.os_version ? `Android ${d.os_version}${d.sdk_int ? ` (API ${d.sdk_int})` : ''}` : 'Android',
      version: d.app_version || '—', region: d.region || d.country || null, place: place(d),
      user: one(d.user)?.full_name || one(d.user)?.email || '', last: d.last_seen,
    }));
    const p = pwa.map((r) => ({
      key: 'p' + r.install_id, kind: 'PWA', os: r.os || 'Other',
      name: r.browser || '—', detail: r.os || '—',
      version: `${r.launches} تشغيل`, region: r.region || r.country || null, place: place(r),
      user: one(r.user)?.full_name || one(r.user)?.email || '', last: r.last_seen,
    }));
    return [...a, ...p].sort((x, y) => +new Date(y.last) - +new Date(x.last));
  }, [apk, pwa]);

  const scoped = rows.filter((r) => tab === 'all' || (tab === 'apk' && r.kind === 'APK') || (tab === 'pwa' && r.kind === 'PWA') || (tab === 'ios' && r.kind === 'PWA' && r.os === 'iOS'));
  const opt = (f: (r: (typeof rows)[number]) => string | null) => [...new Set(scoped.map(f).filter(Boolean) as string[])].sort();
  const ok = (sel: string[], v: string | null) => sel.length === 0 || (v !== null && sel.includes(v));
  const shown = scoped.filter((r) => ok(fKind, r.kind) && ok(fOs, r.os) && ok(fRegion, r.region) &&
    (!q || `${r.name} ${r.detail} ${r.user} ${r.place}`.toLowerCase().includes(q.toLowerCase())));

  // v113: sort on the rows already loaded. The tab counters and the cards above
  // keep counting the whole list, not the sorted page.
  const [sortKey, setSortKey] = useState<'last' | 'name' | 'os' | 'region' | 'user' | 'kind'>('last');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const sortedShown = sortRows(shown, {
    dir: sortDir,
    get: (r) => (sortKey === 'last'
      ? new Date(r.last).getTime()
      : sortKey === 'name'
        ? r.name
        : sortKey === 'os'
          ? r.os
          : sortKey === 'region'
            ? r.place
            : sortKey === 'user'
              ? r.user
              : r.kind),
  });
  const onSort = (key: 'last' | 'name' | 'os' | 'region' | 'user' | 'kind', next: SortDir) => {
    if (sortKey === key) setSortDir(next);
    else { setSortKey(key); setSortDir(next); }
  };

  // Each chip counts one thing and says which: devices that opened the Android app, web
  // app installs, and the iOS part of those installs. There is no «الكل» chip any more —
  // it summed installs and read as a total of the downloads above it, which it never was.
  const tabs: { id: Tab; label: string; n: number }[] = [
    { id: 'apk', label: 'أجهزة APK', n: rows.filter((r) => r.kind === 'APK').length },
    { id: 'pwa', label: 'تثبيتات PWA', n: rows.filter((r) => r.kind === 'PWA').length },
    { id: 'ios', label: 'iOS (ضمن PWA)', n: rows.filter((r) => r.kind === 'PWA' && r.os === 'iOS').length },
  ];

  return (
    <div dir="rtl" className="space-y-5 pb-6">
      <div>
        <div className="flex items-center gap-2">
          <h2 className="text-2xl font-bold text-foreground">التنزيلات</h2>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="شرح طريقة حساب الأرقام"
                className="text-muted-foreground transition-colors hover:text-teal-700 dark:hover:text-teal-400"
              >
                <Info className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-xs leading-relaxed">
              «تحميلات التطبيق» = كل تنزيل لملف الـAPK عدّاه زرار التحميل عندنا، من الموقع أو من التطبيق. التحميلات المباشرة من GitHub لا تُحسب، ورقم GitHub المرجعي في قسم «الزيارات». جهاز آيفون يظهر كصف PWA نظامه iOS، ولا يُحسب مرتين.
            </TooltipContent>
          </Tooltip>
        </div>
        <p className="mt-1 text-muted-foreground">التطبيق على أندرويد (APK) وعلى الويب (PWA).</p>
      </div>

      {/* The period controls the cards follow. They sit above the all-time cards and change
          nothing about the device block below them. */}
      <div className="flex flex-wrap gap-2">
        {PERIODS.map((per) => (
          <button
            key={per.days}
            type="button"
            onClick={() => setDays(per.days)}
            className={`h-9 rounded-full border px-4 text-sm font-medium transition-colors ${days === per.days ? 'border-sky-600 bg-sky-600 text-white' : 'bg-card text-foreground hover:bg-sky-50'}`}
          >
            {per.label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          primary
          icon={<DownloadIcon className="h-5 w-5" />}
          label={days === 0 ? 'تحميلات APK — منذ البداية' : 'تحميلات APK'}
          value={counters?.period?.apkClicks ?? 0}
          sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.clicks ?? [])} tone="invert" />}
          footnote={`الموقع ${counters?.period?.apkBySource.site ?? 0} · التطبيق ${counters?.period?.apkBySource.app ?? 0}`}
        />
        <StatCard
          icon={<Smartphone className="h-5 w-5" />}
          label={days === 0 ? 'أجهزة فتحت — منذ البداية' : 'أجهزة فتحت'}
          value={counters?.period?.devicesOpened ?? 0}
          sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.installs ?? [])} />}
        />
        <StatCard
          icon={<Globe className="h-5 w-5" />}
          label={days === 0 ? 'تثبيتات PWA — منذ البداية' : 'تثبيتات PWA'}
          value={counters?.period?.pwaInstalls ?? 0}
          sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.pwa ?? [])} />}
          footnote={`منها iOS ${counters?.period?.pwaIos ?? 0}`}
        />
      </div>

      {/* The one all-time card, and it says so in its own label. It only appears while a period
          is selected, because «منذ البداية» already is the all-time figure. */}
      {days !== 0 && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <StatCard
            icon={<Smartphone className="h-5 w-5" />}
            label="أجهزة فتحت — منذ البداية"
            value={counters?.apk.installs ?? 0}
            sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.installs ?? [])} />}
          />
          <StatCard
            icon={<Globe className="h-5 w-5" />}
            label="تثبيتات PWA — منذ البداية"
            value={counters?.pwa.total ?? 0}
            sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.pwa ?? [])} />}
            footnote={`منها iOS ${counters?.pwa.ios ?? 0}`}
          />
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => { setTab(t.id); setFKind([]); setFOs([]); setFRegion([]); setQ(''); }}
            className={`h-10 rounded-full border px-4 text-sm font-medium transition-colors ${tab === t.id ? 'border-sky-600 bg-sky-600 text-white dark:bg-sky-600 dark:text-white' : 'bg-card hover:bg-sky-50 text-foreground'}`}
          >
            {t.label} <span className="opacity-70">({t.n})</span>
          </button>
        ))}
      </div>

      {tab === 'apk' ? (
        <AppDevicesView data={apk} busy={busy} msg={msg} onAction={onAction} />
      ) : (
        <section className="space-y-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {tab === 'all' && <MultiFilter label="النوع:" options={opt((r) => r.kind)} value={fKind} onChange={setFKind} />}
            <MultiFilter label="النظام:" options={opt((r) => r.os)} value={fOs} onChange={setFOs} />
            <MultiFilter label="المنطقة:" options={opt((r) => r.region)} value={fRegion} onChange={setFRegion} />
            <div className="relative">
              <Search className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث بالاسم أو المتصفح أو الجهاز" className="h-10 pe-9" />
            </div>
          </div>
          {tab === 'all' && (
            <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs leading-relaxed text-sky-900 dark:bg-white/10 dark:text-foreground">
              إجراءات التحديث والإشعارات والحظر متاحة في تبويب APK فقط.
            </p>
          )}

          <Card className="hidden md:block">
            <CardHeader><CardTitle className="text-sm">{shown.length} صف</CardTitle></CardHeader>
            <CardContent className="overflow-x-auto p-0">
            <table className="w-full min-w-[720px] text-sm">
              <thead className="bg-sky-50 text-xs text-sky-800 dark:bg-sky-500/15 dark:text-foreground dark:bg-white/10 dark:border dark:border-border">
                <tr>
                  <SortTh label="النوع" active={sortKey === 'kind'} dir={sortDir} onSort={(d) => onSort('kind', d)} className="p-3 text-start font-medium" />
                  <SortTh label="الجهاز / المتصفح" active={sortKey === 'name'} dir={sortDir} onSort={(d) => onSort('name', d)} className="p-3 text-start font-medium" />
                  <SortTh label="النظام" active={sortKey === 'os'} dir={sortDir} onSort={(d) => onSort('os', d)} className="p-3 text-start font-medium" />
                  <th className="p-3 text-start font-medium">الإصدار / التشغيل</th>
                  <SortTh label="المنطقة" active={sortKey === 'region'} dir={sortDir} onSort={(d) => onSort('region', d)} className="p-3 text-start font-medium" />
                  <SortTh label="المستخدم" active={sortKey === 'user'} dir={sortDir} onSort={(d) => onSort('user', d)} className="p-3 text-start font-medium" />
                  <SortTh label="آخر ظهور" active={sortKey === 'last'} dir={sortDir} onSort={(d) => onSort('last', d)} className="p-3 text-start font-medium" />
                </tr>
              </thead>
              <tbody>
                {sortedShown.map((r) => (
                  <tr key={r.key} className="border-t align-top transition-colors hover:bg-sky-50/50 dark:hover:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border">
                    <td className="p-3"><Badge variant="secondary" className="text-[10px]">{r.kind}</Badge></td>
                    <td className="whitespace-nowrap p-3" dir="ltr">{r.name}</td>
                    <td className="whitespace-nowrap p-3" dir="ltr">{r.detail}</td>
                    <td className="whitespace-nowrap p-3" dir="ltr">{r.version}</td>
                    <td className="p-3">{r.place || '—'}</td>
                    <td className="p-3">{r.user || <span className="text-muted-foreground">لم يسجّل دخول</span>}</td>
                    <td className="whitespace-nowrap p-3">{ago(r.last)}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-muted-foreground">لا توجد صفوف</td></tr>}
              </tbody>
            </table>
            </CardContent>
          </Card>
          <div className="space-y-2 md:hidden">
            {sortedShown.map((r) => (
              <Card key={r.key} className="p-3 text-sm">
                {/* Line 1: the device, and what kind of client it is */}
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium" dir="ltr">{r.name}</span>
                  <Badge variant="secondary" className="shrink-0 text-[10px]">{r.kind}</Badge>
                </div>
                {/* Line 2: system and app version */}
                <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="truncate" dir="ltr">{r.detail}{r.version && r.version !== '—' ? ` · ${r.version}` : ''}</span>
                </div>
                {/* Line 3: place and account */}
                <div className="mt-1 truncate text-xs">{r.place || '—'} · {r.user || 'لم يسجّل دخول'}</div>
                {/* Line 4: last activity, labelled and part of the card */}
                <div className="mt-1.5 flex items-center gap-1 border-t pt-1.5 text-[11px] text-muted-foreground">
                  <Clock className="h-3 w-3" />
                  آخر نشاط {ago(r.last)}
                </div>
              </Card>
            ))}
            {shown.length === 0 && <p className="p-6 text-center text-muted-foreground">لا توجد صفوف</p>}
          </div>
        </section>
      )}
    </div>
  );
}
