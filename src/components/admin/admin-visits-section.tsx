'use client';

import { useCallback, useEffect, useState } from 'react';
import { Globe, Smartphone, MapPin, TrendingUp, Download, MonitorSmartphone } from 'lucide-react';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import Sparkline from '@/components/shared/sparkline';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTranslations } from '@/i18n/use-translations';
import type { VisitPeriod } from '@/lib/visit-periods';

interface Place { name: string; count: number }
interface Summary {
  total: number; raw_total?: number; filtered_total?: number;
  by_platform: Record<string, number>; by_site: Record<string, number>;
  countries: Place[]; cities: Place[];
}
interface Downloads { total: number; site: number; app: number; last24: number; previous_total?: number; all_time?: number }
interface GithubRef { total: number; latest_version: string | null; latest_downloads: number }
interface Payload {
  period: VisitPeriod;
  current: Summary;
  previous: Summary;
  series: { day: string; visits: number }[];
  series_split: { day: string; visits: number; web: number; app: number; download_site: number }[];
  downloads_series: { day: string; downloads: number }[];
  downloads: Downloads | null;
  channels?: {
    apk: { downloads: number; downloads_site: number; downloads_app: number; devices_opened: number; devices_all_time: number };
    pwa: { installs: number; installs_all_time: number; ios_installs: number; ios_installs_all_time: number };
    ios_has_app: boolean;
  };
  github: GithubRef | null;
  range_from?: string;
  range_to?: string;
}

/** A Cairo calendar date `days` ago as YYYY-MM-DD, for the custom range's first value. */
function isoDaysAgo(days: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(Date.now() - days * 86_400_000));
}

const EMPTY: Summary = { total: 0, by_platform: {}, by_site: {}, countries: [], cities: [] };

const token = async () => (await supabase.auth.getSession()).data.session?.access_token || '';

function PlaceList({ title, icon, rows, empty }: { title: string; icon: React.ReactNode; rows: Place[]; empty: string }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          {icon}
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-1.5">
        {rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">{empty}</p>
        ) : (
          rows.map((row) => (
            <div key={row.name} className="flex items-center justify-between gap-3 text-sm">
              <span className="truncate">{row.name}</span>
              <span className="tabular-nums text-muted-foreground">{row.count}</span>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Admin section: how many real people visited, from where, and how many downloaded
 * the app — over a day, a month or a year. Every number here is a real-visit count:
 * bots and datacenter traffic are left out upstream. Nothing identifies a visitor.
 */
export default function AdminVisitsSection() {
  const { t } = useTranslations();
  const [period, setPeriod] = useState<VisitPeriod>('day');
  // The custom range starts on the last seven days, so switching to «مخصص» shows
  // something real before the admin touches a date field.
  const [from, setFrom] = useState<string>(() => isoDaysAgo(6));
  const [to, setTo] = useState<string>(() => isoDaysAgo(0));
  const [applied, setApplied] = useState<{ from: string; to: string }>({ from: isoDaysAgo(6), to: isoDaysAgo(0) });
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    try {
      const authToken = await token();
      if (!authToken) return;
      const query = period === 'custom'
        ? `period=custom&from=${encodeURIComponent(applied.from)}&to=${encodeURIComponent(applied.to)}`
        : `period=${period}`;
      const res = await fetch(`/api/admin/visits?${query}`, { headers: { Authorization: `Bearer ${authToken}` } });
      const json = await res.json().catch(() => null);
      if (json?.success) {
        setData({
          period: json.period ?? period,
          current: json.current ?? EMPTY,
          previous: json.previous ?? EMPTY,
          series: json.series ?? [],
          series_split: json.series_split ?? [],
          downloads_series: json.downloads_series ?? [],
          downloads: json.downloads ?? null,
          channels: json.channels ?? undefined,
          github: json.github ?? null,
          range_from: json.range_from,
          range_to: json.range_to,
        });
        setFailed(false);
        setRefreshedAt(new Date());
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    }
  }, [period, applied]);

  useEffect(() => { void load(); }, [load]);

  const current = data?.current ?? EMPTY;
  const previous = data?.previous ?? EMPTY;
  const downloads = data?.downloads ?? null;
  const github = data?.github ?? null;
  const channels = data?.channels ?? null;

  const split = data?.series_split ?? [];
  const seriesFor = (key: 'visits' | 'web' | 'app' | 'download_site') => split.map((row) => Number(row[key] ?? 0));

  const web = current.by_platform.web ?? 0;
  const app = current.by_platform.app ?? 0;
  const downloadSite = current.by_site.download ?? 0;
  const prevWeb = previous.by_platform.web ?? 0;
  const prevApp = previous.by_platform.app ?? 0;
  const prevDownloadSite = previous.by_site.download ?? 0;

  const periods: { id: VisitPeriod; label: string }[] = [
    { id: '7d', label: t('admin.visits.period7d') },
    { id: '30d', label: t('admin.visits.period30d') },
    { id: 'day', label: t('admin.visits.periodDay') },
    { id: 'month', label: t('admin.visits.periodMonth') },
    { id: 'year', label: t('admin.visits.periodYear') },
    { id: 'custom', label: t('admin.visits.periodCustom') },
  ];

  const rangeLabel = data?.range_from && data?.range_to
    ? t('admin.visits.rangeShowing', { from: data.range_from, to: data.range_to })
    : null;
  // The place lists answer to the same window as the chart. For a custom range the chip
  // label alone («مخصص») says nothing, so they carry the two dates instead.
  const listSuffix = period === 'custom' && data?.range_from && data?.range_to
    ? `${data.range_from} → ${data.range_to}`
    : (periods.find((p) => p.id === period)?.label ?? '');

  return (
    <div className="space-y-4">
      {/* The exclusion is a setting, not a rule in this screen: say it so the numbers
          are not read as the whole truth. */}
      <p className="text-[11px] leading-5 text-muted-foreground">
        {t('admin.visits.hiddenCountriesNote')}
      </p>

      <div className="flex flex-wrap gap-2">
        {periods.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => setPeriod(p.id)}
            // The active chip stays a filled sky pill in both themes: the old dark
            // override painted near-white text on a near-white card, so the label
            // vanished and the button read as an empty box.
            className={`h-9 rounded-full border px-4 text-sm font-medium transition-colors ${period === p.id ? 'border-sky-600 bg-sky-600 text-white hover:bg-sky-700 dark:border-sky-600 dark:bg-sky-600 dark:text-white dark:hover:bg-sky-700' : 'border-border bg-card text-foreground hover:bg-sky-50 dark:hover:bg-white/10'}`}
          >
            {p.label}
          </button>
        ))}
        {period === 'custom' && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-[11px] text-muted-foreground">
              <span className="mb-1 block">{t('admin.visits.customFrom')}</span>
              <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-9 w-36 text-xs" />
            </label>
            <label className="text-[11px] text-muted-foreground">
              <span className="mb-1 block">{t('admin.visits.customTo')}</span>
              <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-9 w-36 text-xs" />
            </label>
            <Button
              size="sm"
              className="h-9"
              onClick={() => setApplied({ from, to })}
              disabled={!from || !to || from > to}
            >
              {t('admin.visits.customApply')}
            </Button>
          </div>
        )}
        <button
          type="button"
          onClick={() => void load()}
          className="ms-auto h-9 rounded-full border border-sky-200 bg-card px-4 text-sm font-medium text-sky-700 transition-colors hover:bg-sky-50 dark:border-border dark:text-foreground dark:hover:bg-white/10"
        >
          {t('admin.visits.refresh')}
        </button>
        {refreshedAt && (
          <span className="self-center text-xs text-muted-foreground">
            {t('admin.visits.updatedAt')} {refreshedAt.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard
          className="sm:row-span-2"
          icon={<TrendingUp className="h-5 w-5" />}
          label={t('admin.visits.realVisits')}
          value={data ? current.total : '—'}
          primary
          valueSize="lg"
          sparkline={<Sparkline values={seriesFor('visits')} tone="invert" height={44} />}
        />
        <StatCard
          icon={<Globe className="h-5 w-5" />}
          label={t('admin.visits.todayWeb')}
          value={data ? web : '—'}
          valueSize="lg"
          sparkline={<Sparkline values={seriesFor('web')} />}
        />
        <StatCard
          icon={<Smartphone className="h-5 w-5" />}
          label={t('admin.visits.todayApp')}
          value={data ? app : '—'}
          valueSize="lg"
          sparkline={<Sparkline values={seriesFor('app')} />}
        />
        <StatCard
          icon={<MonitorSmartphone className="h-5 w-5" />}
          label={t('admin.visits.downloadSiteVisits')}
          value={data ? downloadSite : '—'}
          valueSize="lg"
          sparkline={<Sparkline values={seriesFor('download_site')} />}
        />
        <div className="space-y-1">
          <StatCard
            icon={<Download className="h-5 w-5" />}
            label={t('admin.visits.downloadsPeriod', { period: periods.find((p) => p.id === period)?.label ?? '' })}
            value={downloads ? downloads.total : '—'}
            valueSize="lg"
            sparkline={<Sparkline values={(data?.downloads_series ?? []).map((row) => Number(row.downloads ?? 0))} />}
          />
          {downloads?.all_time !== undefined && (
            <p className="px-1 text-[11px] leading-snug text-muted-foreground">
              {t('admin.visits.downloadsAllTime', { total: downloads.all_time })}
            </p>
          )}
        </div>
      </div>

      {failed && <p className="text-xs text-destructive">{t('admin.visits.loadFailed')}</p>}

      {channels && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold">{t('admin.visits.channelsTitle')}</CardTitle>
            {rangeLabel && <p className="text-[11px] text-muted-foreground">{rangeLabel}</p>}
          </CardHeader>
          <CardContent className="overflow-x-auto pt-0">
            <table className="w-full text-xs">
              <thead className="text-[11px] text-muted-foreground">
                <tr>
                  <th className="p-2 text-start font-semibold">{t('admin.visits.chChannel')}</th>
                  <th className="p-2 text-start font-semibold">{t('admin.visits.chDownloads')}</th>
                  <th className="p-2 text-start font-semibold">{t('admin.visits.chOpens')}</th>
                  <th className="p-2 text-start font-semibold">{t('admin.visits.chSinceStart')}</th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-t align-top">
                  <td className="p-2 font-medium">{t('admin.visits.chApk')}</td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.apk.downloads}</span>
                    <span className="block text-[10px] text-muted-foreground">
                      {t('admin.visits.chSiteApp', { site: channels.apk.downloads_site, app: channels.apk.downloads_app })}
                    </span>
                  </td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.apk.devices_opened}</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chDevicesOpenedShort')}</span>
                  </td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.apk.devices_all_time}</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chDevicesShort')}</span>
                  </td>
                </tr>
                <tr className="border-t align-top">
                  <td className="p-2 font-medium">{t('admin.visits.chIos')}</td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.pwa.ios_installs}</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chSubsetShort')}</span>
                  </td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">—</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chIosNoApp')}</span>
                  </td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.pwa.ios_installs_all_time}</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chSubsetShort')}</span>
                  </td>
                </tr>
                <tr className="border-t align-top">
                  <td className="p-2 font-medium">{t('admin.visits.chPwa')}</td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.pwa.installs}</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chInstallsShort')}</span>
                  </td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">—</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chNotRecordedShort')}</span>
                  </td>
                  <td className="p-2">
                    <span className="block text-base font-semibold">{channels.pwa.installs_all_time}</span>
                    <span className="block text-[10px] text-muted-foreground">{t('admin.visits.chInstallsShort')}</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold">{t('admin.visits.chartTitle')}</CardTitle>
          {rangeLabel && <p className="text-[11px] text-muted-foreground">{rangeLabel}</p>}
        </CardHeader>
        <CardContent className="h-64 w-full min-w-0 pt-0 pb-2" dir="ltr">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={data?.series ?? []} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
              <defs>
                <linearGradient id="visitsFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#0284c7" stopOpacity={0.35} />
                  <stop offset="100%" stopColor="#0284c7" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
              <XAxis dataKey="day" tick={{ fontSize: 10 }} tickFormatter={(d: string) => d.slice(5)} />
              <YAxis tick={{ fontSize: 10 }} allowDecimals={false} />
              <Tooltip />
              <Area type="monotone" dataKey="visits" stroke="#0284c7" strokeWidth={2} fill="url(#visitsFill)" />
            </AreaChart>
          </ResponsiveContainer>
        </CardContent>
      </Card>



      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {/* The period is part of the heading: without it the lists read as all-time. */}
        <PlaceList title={`${t('admin.visits.topCountries')} · ${listSuffix}`} icon={<Globe className="h-4 w-4" />} rows={current.countries} empty={t('admin.visits.noData')} />
        <PlaceList title={`${t('admin.visits.topCities')} · ${listSuffix}`} icon={<MapPin className="h-4 w-4" />} rows={current.cities} empty={t('admin.visits.noData')} />
      </div>

      <p className="text-[11px] leading-snug text-muted-foreground">{t('admin.visits.note')}</p>
    </div>
  );
}
