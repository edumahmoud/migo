'use client';

import { useEffect, useState } from 'react';
import type { ComponentType } from 'react';
import { tr } from '@/lib/tr';
import { ArrowDownToLine, CheckCircle2, Gauge, Sparkles, Smartphone } from 'lucide-react';

type Notes = { fixes: string[]; features: string[]; improvements: string[]; other: string[] };
type Latest = { versionCode: number; versionName: string; apkUrl: string; notes: Notes };

interface CapacitorLike {
  isNativePlatform?: () => boolean;
  nativePromise?: (plugin: string, method: string) => Promise<{ version?: string; build?: string }>;
}

const EMPTY: Notes = { fixes: [], features: [], improvements: [], other: [] };

/**
 * "تحديث التطبيق" card: what changed in the newest published APK, grouped into fixes / new / improvements.
 * Inside the app it compares the installed build with the published one; in a browser it invites the install.
 * The text comes from the release itself (release-notes.json -> version.json -> /api/app/latest), never fixed copy.
 */
export default function AppUpdateCard() {
  const [latest, setLatest] = useState<Latest | null>(null);
  const [installed, setInstalled] = useState<{ version: string; build: number } | null>(null);
  const [inApp, setInApp] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const cap = (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
    const native = !!cap?.isNativePlatform?.();
    setInApp(native);
    if (native && cap?.nativePromise) {
      cap
        .nativePromise('App', 'getInfo')
        .then((info) => {
          if (cancelled) return;
          setInstalled({ version: info?.version || '', build: Number(info?.build) || 0 });
        })
        .catch(() => {});
    }
    fetch('/api/app/latest', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Latest | null) => {
        if (cancelled || !j || !j.versionName) return;
        setLatest({
          versionCode: j.versionCode || 0,
          versionName: j.versionName,
          apkUrl: j.apkUrl || '',
          notes: { ...EMPTY, ...(j.notes || {}) },
        });
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setReady(true); });
    return () => { cancelled = true; };
  }, []);

  if (!latest) return null;

  const hasUpdate = inApp && installed !== null && latest.versionCode > (installed.build || 0);
  const upToDate = inApp && installed !== null && !hasUpdate;
  const groups: { key: keyof Notes; title: string; icon: ComponentType<{ className?: string }>; tint: string }[] = [
    { key: 'features', title: tr('إضافات جديدة', 'New'), icon: Sparkles, tint: 'text-sky-600 dark:text-foreground' },
    // Fixes and improvements share one heading: the notes say what got better,
    // not which old bug it was.
    { key: 'improvements', title: tr('تحسينات', 'Improvements'), icon: Gauge, tint: 'text-indigo-600 dark:text-foreground' },
    { key: 'other', title: tr('ما الجديد', 'What is new'), icon: Sparkles, tint: 'text-muted-foreground' },
  ];
  // Fixes read as improvements here: one heading, what got better.
  const notes = { ...latest.notes, improvements: [...latest.notes.improvements, ...latest.notes.fixes] };
  const visible = groups.filter((g) => notes[g.key].length > 0);
  const total = visible.reduce((n, g) => n + notes[g.key].length, 0);

  return (
    <div
      className={`rounded-2xl border bg-card p-4 shadow-sm transition-all duration-500 ${ready ? 'opacity-100' : 'opacity-0'} ${
        hasUpdate ? 'border-sky-300 ring-2 ring-sky-200/60 dark:border-border dark:ring-sky-900/40 dark:ring-white/10' : ''
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold">
            <Smartphone className="h-4 w-4 text-sky-600 dark:text-foreground" />
            {tr('تحديث التطبيق', 'App update')}
            {hasUpdate && (
              <span className="inline-flex items-center gap-1 rounded-full bg-sky-50 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-500 dark:bg-white/10 dark:border dark:border-border" />
                {tr('جديد', 'New')}
              </span>
            )}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {hasUpdate
              ? tr(`الإصدار ${latest.versionName} متاح الآن، وأنت على ${installed?.version || '—'}.`, `Version ${latest.versionName} is available, you are on ${installed?.version || '—'}.`)
              : upToDate
                ? tr(`أنت على أحدث إصدار (${latest.versionName}).`, `You are on the newest version (${latest.versionName}).`)
                : tr(`أحدث إصدار ${latest.versionName}. ثبّت التطبيق للدخول وتأكيد الحضور بسهولة.`, `Newest version ${latest.versionName}. Install the app to sign in and confirm attendance easily.`)}
          </p>
        </div>
        {upToDate && <CheckCircle2 className="h-5 w-5 shrink-0 text-teal-600 transition-transform duration-500 dark:text-foreground" />}
      </div>

      {total > 0 && (
        <div className="mt-3 space-y-3">
          {visible.map((g) => (
            <div key={g.key}>
              <p className={`flex items-center gap-1.5 text-[11px] font-semibold ${g.tint}`}>
                <g.icon className="h-3.5 w-3.5" />
                {g.title}
              </p>
              <ul className="mt-1 space-y-1">
                {notes[g.key].map((item, i) => (
                  <li key={i} className="flex gap-1.5 text-xs leading-relaxed text-foreground/90">
                    <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-muted-foreground/50" />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {(hasUpdate || !upToDate) && (
        <a
          href="/download/apk"
          className="mt-3 inline-flex items-center gap-2 rounded-xl bg-gradient-to-l from-sky-700 to-teal-600 px-3 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border"
        >
          <ArrowDownToLine className="h-3.5 w-3.5" />
          {hasUpdate ? tr('تحديث الآن', 'Update now') : tr('تنزيل التطبيق', 'Download the app')}
        </a>
      )}
    </div>
  );
}
