'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download as DownloadIcon, Smartphone, Globe, Apple, Info } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import Sparkline from '@/components/shared/sparkline';
import { cumulativeByMonth } from '@/lib/series';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * التنزيلات.
 *
 * Every number on this tab follows the chosen period, and the only all-time figure is the one card
 * whose label says «منذ البداية». Nothing here repeats a number that another card already shows, and
 * the device table is gone: the cards carry what it used to list.
 */
interface PeriodCounts {
  apkClicks: number;
  apkBySource: { site: number; app: number };
  devicesOpened: number;
  pwaInstalls: number;
  pwaIos: number;
}
interface Counters {
  apk: { clicks: number; clicks24: number; installs: number; installs24: number; bySource: { site: number; app: number } };
  pwa: { total: number; active24: number; ios: number };
  series?: { clicks: string[]; installs: string[]; pwa: string[]; pwaIos: string[] };
  days: number;
  period: PeriodCounts;
}

const token = async () => (await supabase.auth.getSession()).data.session?.access_token || '';

const PERIODS: Array<{ days: number; label: string }> = [
  { days: 7, label: '٧ أيام' },
  { days: 30, label: '٣٠ يومًا' },
  { days: 90, label: '٩٠ يومًا' },
  { days: 0, label: 'منذ البداية' },
];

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
  const [days, setDays] = useState(30);
  const [counters, setCounters] = useState<Counters | null>(null);

  const load = useCallback(async () => {
    try {
      const t = await token();
      if (!t) return;
      const r = await fetch(`/api/admin/downloads?days=${days}`, { headers: { Authorization: `Bearer ${t}` } });
      const j = await r.json();
      if (j?.success) setCounters(j as Counters);
    } catch { /* keep what we have */ }
  }, [days]);
  useEffect(() => { load(); }, [load]);

  const p = counters?.period;
  const sinceStart = days === 0;

  return (
    <div dir="rtl" className="space-y-5 pb-6">
      <div>
        <div className="flex items-center gap-2">
          <h2 className="text-2xl font-bold text-foreground">التنزيلات</h2>
          <Tooltip>
            <TooltipTrigger asChild>
              <button type="button" aria-label="شرح طريقة حساب الأرقام" className="text-muted-foreground transition-colors hover:text-teal-700 dark:hover:text-teal-400">
                <Info className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-xs leading-relaxed">
              «تحميلات APK» = كل تنزيل لملف التطبيق عدّاه زرار التحميل عندنا، من الموقع أو من التطبيق. التحميلات المباشرة من GitHub لا تُحسب. جهاز آيفون يُحسب داخل تثبيتات PWA، ولا يُحسب مرتين.
            </TooltipContent>
          </Tooltip>
        </div>
        <p className="mt-1 text-muted-foreground">التطبيق على أندرويد (APK) وعلى الويب (PWA).</p>
      </div>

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
          label={sinceStart ? 'تحميلات APK — منذ البداية' : 'تحميلات APK'}
          value={p?.apkClicks ?? 0}
          sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.clicks ?? [])} tone="invert" />}
          footnote={`الموقع ${p?.apkBySource.site ?? 0} · التطبيق ${p?.apkBySource.app ?? 0}`}
        />
        <StatCard
          icon={<Smartphone className="h-5 w-5" />}
          label={sinceStart ? 'أجهزة فتحت — منذ البداية' : 'أجهزة فتحت'}
          value={p?.devicesOpened ?? 0}
          sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.installs ?? [])} />}
        />
        <StatCard
          icon={<Globe className="h-5 w-5" />}
          label={sinceStart ? 'تثبيتات PWA — منذ البداية' : 'تثبيتات PWA'}
          value={p?.pwaInstalls ?? 0}
          sparkline={<Sparkline values={cumulativeByMonth(counters?.series?.pwa ?? [])} />}
          footnote={`منها iOS ${p?.pwaIos ?? 0}`}
        />
      </div>

      {/* The one card that is always all-time, and says so in its own label. */}
      {!sinceStart && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <StatCard
            icon={<Apple className="h-5 w-5" />}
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
    </div>
  );
}
