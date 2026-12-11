'use client';

import { useCallback, useEffect, useState } from 'react';
import { Globe, Smartphone, MapPin, TrendingUp, Download, MonitorSmartphone } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import StatCard from '@/components/shared/stat-card';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useTranslations } from '@/i18n/use-translations';

interface Place { name: string; count: number }
interface Summary { total: number; raw_total?: number; filtered_total?: number; by_platform: Record<string, number>; by_site: Record<string, number>; countries: Place[]; cities: Place[] }
interface Downloads { total: number; site: number; app: number; last24: number }
interface GithubRef { total: number; latest_version: string | null; latest_downloads: number; latest_published_at: string | null; checked_at: string }
interface Payload { today: Summary; week: Summary; downloads: Downloads | null; github: GithubRef | null }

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
 * Admin card: how many visits the site and the app had today, and where they
 * came from over the last seven days. Numbers only — nothing here identifies a
 * visitor.
 */
export default function AdminVisitsSection() {
  const { t } = useTranslations();
  const [data, setData] = useState<Payload | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const authToken = await token();
      if (!authToken) return;
      const res = await fetch('/api/admin/visits', { headers: { Authorization: `Bearer ${authToken}` } });
      const json = await res.json().catch(() => null);
      if (json?.success) {
        setData({ today: json.today ?? EMPTY, week: json.week ?? EMPTY, downloads: json.downloads ?? null, github: json.github ?? null });
        setFailed(false);
      } else {
        setFailed(true);
      }
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const today = data?.today ?? EMPTY;
  const week = data?.week ?? EMPTY;
  const web = today.by_platform.web ?? 0;
  const app = today.by_platform.app ?? 0;
  const downloadSite = today.by_site.download ?? 0;
  const downloads = data?.downloads ?? null;
  const github = data?.github ?? null;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatCard icon={<TrendingUp className="h-5 w-5" />} label={t('admin.visits.todayTotal')} value={data ? today.total : '—'} color="ocean" />
        <StatCard icon={<Globe className="h-5 w-5" />} label={t('admin.visits.todayWeb')} value={data ? web : '—'} color="teal" />
        <StatCard icon={<Smartphone className="h-5 w-5" />} label={t('admin.visits.todayApp')} value={data ? app : '—'} color="violet" />
        <StatCard icon={<MonitorSmartphone className="h-5 w-5" />} label={t('admin.visits.downloadSiteToday')} value={data ? downloadSite : '—'} color="sky" />
        <StatCard
          icon={<Download className="h-5 w-5" />}
          label={t('admin.visits.downloadsTotal')}
          value={downloads ? downloads.total : '—'}
          color="amber"
        />
      </div>

      {downloads && (
        <div className="space-y-0.5">
          <p className="text-[11px] leading-snug text-muted-foreground">
            {t('admin.visits.downloadsBreakdown', {
              site: downloads.site,
              app: downloads.app,
              last24: downloads.last24,
            })}
          </p>
          {github && (
            <p className="text-[11px] leading-snug text-muted-foreground">
              {t('admin.visits.downloadsGithubRef', { total: github.total, latest: github.latest_downloads })}
            </p>
          )}
        </div>
      )}

      {failed && <p className="text-xs text-destructive">{t('admin.visits.loadFailed')}</p>}

      {data && (
        <p className="text-[11px] leading-snug text-muted-foreground">
          {t('admin.visits.filterNote', {
            raw: today.raw_total ?? today.total,
            filtered: today.filtered_total ?? 0,
          })}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <PlaceList
          title={t('admin.visits.topCountries')}
          icon={<Globe className="h-4 w-4" />}
          rows={week.countries}
          empty={t('admin.visits.noData')}
        />
        <PlaceList
          title={t('admin.visits.topCities')}
          icon={<MapPin className="h-4 w-4" />}
          rows={week.cities}
          empty={t('admin.visits.noData')}
        />
      </div>

      <p className="text-[11px] leading-snug text-muted-foreground">{t('admin.visits.note')}</p>
    </div>
  );
}
