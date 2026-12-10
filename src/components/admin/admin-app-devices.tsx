'use client';

import { useState } from 'react';
import { Search, Send, RefreshCw, Ban, X, ChevronDown, ListChecks, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { useLocaleStore } from '@/i18n/locale-store';
import { SortTh } from '@/components/ui/sort-th';
import { sortRows, type SortDir } from '@/lib/ui/sort';

const FILTER_TEXT = {
  ar: { all: 'الكل', picked: 'محدد', none: 'لا توجد قيم', clear: 'مسح هذا الفلتر', collapse: 'طي', expand: 'توسيع' },
  en: { all: 'All', picked: 'selected', none: 'No values', clear: 'Clear this filter', collapse: 'Collapse', expand: 'Expand' },
} as const;
const useFilterText = () => (useLocaleStore((s) => s.locale) === 'ar' ? FILTER_TEXT.ar : FILTER_TEXT.en);

export interface Device {
  device_id: string; first_seen: string; last_seen: string; app_version: string | null; model: string | null;
  os_version: string | null; manufacturer?: string | null; sdk_int?: number | null; ip: string | null; country: string | null; region: string | null; city: string | null;
  update_from_version: string | null; notice: string | null; user_id: string | null; blocked?: boolean;
  user: { full_name?: string; email?: string } | { full_name?: string; email?: string }[] | null;
}

export const one = <T,>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : v ?? undefined);
const userName = (d: Device) => one(d.user)?.full_name || '';
const userEmail = (d: Device) => one(d.user)?.email || '';
const hwName = (d: Device) => [d.manufacturer, d.model].filter(Boolean).join(' ') || '';
const osName = (d: Device) => (d.os_version ? `${d.os_version}${d.sdk_int ? ` (API ${d.sdk_int})` : ''}` : '');
export const place = (d: Device) => [d.city, d.region, d.country].filter(Boolean).join('، ');
export const regionKey = (d: Device) => d.region || d.country || null;
const needsUpdate = (d: Device) => !!d.update_from_version && d.update_from_version === d.app_version;
const statusOf = (d: Device): string[] => {
  const s: string[] = [];
  if (d.blocked) s.push('محظور');
  if (needsUpdate(d)) s.push('تحديث مطلوب');
  if (d.notice) s.push('عليه إشعار');
  return s.length ? s : ['عادي'];
};
export const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'الآن';
  if (m < 60) return `منذ ${m} دقيقة`;
  if (m < 1440) return `منذ ${Math.round(m / 60)} ساعة`;
  return `منذ ${Math.round(m / 1440)} يوم`;
};

const STATUS_STYLE: Record<string, string> = {
  'عادي': 'bg-muted text-muted-foreground',
  'تحديث مطلوب': 'bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-foreground',
  'محظور': 'bg-red-100 text-red-800 dark:bg-rose-500/15 dark:text-rose-300',
  'عليه إشعار': 'bg-sky-100 text-sky-800 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm dark:text-foreground',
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
export function MultiFilter({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  const ft = useFilterText();
  return (
    <details className="group relative">
      <summary className="flex h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-lg border bg-background px-3 text-sm hover:bg-muted/50">
        <span className="truncate">
          <span className="text-muted-foreground">{label}</span>
          <span className="ms-1.5 font-medium">{value.length ? `${value.length} ${ft.picked}` : ft.all}</span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute inset-x-0 z-20 mt-1 max-h-60 min-w-44 overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-lg">
        {options.length === 0 && <div className="p-2 text-xs text-muted-foreground">{ft.none}</div>}
        {options.map((o) => (
          <label key={o} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted" dir="ltr">
            <input type="checkbox" className="h-4 w-4" checked={value.includes(o)} onChange={() => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o])} />
            <span className="truncate">{o}</span>
          </label>
        ))}
        {value.length > 0 && (
          <button className="mt-1 w-full rounded-md p-1.5 text-center text-xs text-primary hover:bg-muted" onClick={() => onChange([])}>{ft.clear}</button>
        )}
      </div>
    </details>
  );
}

/** Brand -> models filter: each brand appears once with an expandable list of its models. */
export interface FilterGroup { label: string; items: { value: string; label: string; count: number }[] }
export function GroupedMultiFilter({ label, groups, value, onChange }: { label: string; groups: FilterGroup[]; value: string[]; onChange: (v: string[]) => void }) {
  const ft = useFilterText();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const flip = (k: string) => setOpen((p) => { const n = new Set(p); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggleItem = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);
  const toggleGroup = (g: FilterGroup) => {
    const vals = g.items.map((i) => i.value);
    const all = vals.every((v) => value.includes(v));
    onChange(all ? value.filter((x) => !vals.includes(x)) : [...new Set([...value, ...vals])]);
  };
  return (
    <details className="group relative">
      <summary className="flex h-10 cursor-pointer list-none items-center justify-between gap-2 rounded-lg border bg-background px-3 text-sm hover:bg-muted/50">
        <span className="truncate">
          <span className="text-muted-foreground">{label}</span>
          <span className="ms-1.5 font-medium">{value.length ? `${value.length} ${ft.picked}` : ft.all}</span>
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      <div className="absolute inset-x-0 z-20 mt-1 max-h-72 min-w-52 overflow-y-auto rounded-lg border bg-popover p-1.5 shadow-lg">
        {groups.length === 0 && <div className="p-2 text-xs text-muted-foreground">{ft.none}</div>}
        {groups.map((g) => {
          const picked = g.items.filter((i) => value.includes(i.value)).length;
          const all = picked === g.items.length;
          const isOpen = open.has(g.label);
          return (
            <div key={g.label}>
              <div className="flex items-center gap-1 rounded-md px-1 py-1 text-sm hover:bg-muted">
                <button type="button" aria-label={isOpen ? ft.collapse : ft.expand} className="rounded p-1 hover:bg-background" onClick={() => flip(g.label)}>
                  <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${isOpen ? '' : '-rotate-90 rtl:rotate-90'}`} />
                </button>
                <label className="flex flex-1 cursor-pointer items-center gap-2 px-1 py-0.5">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={all}
                    ref={(el) => { if (el) el.indeterminate = picked > 0 && !all; }}
                    onChange={() => toggleGroup(g)}
                  />
                  <span className="truncate font-bold">{g.label}</span>
                  <span className="ms-auto text-xs font-bold tabular-nums text-foreground">{g.items.reduce((n, i) => n + i.count, 0)}</span>
                </label>
              </div>
              {isOpen && g.items.map((i) => (
                <label key={i.value} className="flex cursor-pointer items-center gap-2 rounded-md py-1.5 ps-14 pe-2 text-sm hover:bg-muted">
                  <input type="checkbox" className="h-4 w-4" checked={value.includes(i.value)} onChange={() => toggleItem(i.value)} />
                  <span className="truncate font-light text-foreground/70">{i.label}</span>
                  <span className="ms-auto text-xs font-light tabular-nums text-muted-foreground">{i.count}</span>
                </label>
              ))}
            </div>
          );
        })}
        {value.length > 0 && (
          <button className="mt-1 w-full rounded-md p-1.5 text-center text-xs text-primary hover:bg-muted" onClick={() => onChange([])}>{ft.clear}</button>
        )}
      </div>
    </details>
  );
}

/** Device ID shown masked (last 6 characters only). Tap to reveal in full, tap again to mask. */
function DeviceIdChip({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      dir="ltr"
      onClick={() => setOpen((v) => !v)}
      title={open ? 'اضغط للإخفاء' : 'اضغط لإظهار المعرّف كاملاً'}
      className="inline-flex min-h-6 max-w-full items-center rounded bg-muted/60 px-1.5 py-0.5 text-start font-mono text-[11px] text-muted-foreground hover:bg-muted"
    >
      <span className="break-all">{open ? id : `••••${id.slice(-6)}`}</span>
    </button>
  );
}

export interface AppDevicesViewProps {
  data: { total: number; active24h: number; devices: Device[] } | null;
  busy: boolean;
  msg: string;
  onAction: (action: string, ids: string[], extra?: Record<string, unknown>) => Promise<void> | void;
}

/** The device list: filters, selection bar with actions, and the table (cards on small screens). */
export function AppDevicesView({ data, busy, msg, onAction }: AppDevicesViewProps) {
  const [confirmDev, setConfirmDev] = useState<Device | null>(null);
  const onBan = (d: Device) => setConfirmDev(d);
  const [fModel, setFModel] = useState<string[]>([]);
  const [fOs, setFOs] = useState<string[]>([]);
  const [fVersion, setFVersion] = useState<string[]>([]);
  const [fRegion, setFRegion] = useState<string[]>([]);
  const [fStatus, setFStatus] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  const [showNotice, setShowNotice] = useState(false);
  const [notice, setNotice] = useState('');

  const devices = data?.devices ?? [];
  const opts = (f: (d: Device) => string | null) => [...new Set(devices.map(f).filter(Boolean) as string[])].sort();
  const modelGroups: FilterGroup[] = (() => {
    const m = new Map<string, FilterGroup>();
    for (const d of devices) {
      const full = hwName(d);
      if (!full) continue;
      const brand = (d.manufacturer || '').trim();
      const key = brand.toUpperCase();
      const g = m.get(key) ?? { label: brand ? (brand === brand.toLowerCase() ? brand.charAt(0).toUpperCase() + brand.slice(1) : brand) : 'أخرى', items: [] };
      const it = g.items.find((i) => i.value === full);
      if (it) it.count += 1; else g.items.push({ value: full, label: (d.model || full).trim(), count: 1 });
      m.set(key, g);
    }
    return [...m.values()].map((g) => ({ ...g, items: g.items.sort((a, b) => a.label.localeCompare(b.label)) })).sort((a, b) => a.label.localeCompare(b.label));
  })();
  const ok = (sel: string[], v: string | null) => sel.length === 0 || (v !== null && sel.includes(v));
  const shown = devices.filter((d) =>
    ok(fModel, hwName(d) || null) && ok(fOs, d.os_version) && ok(fVersion, d.app_version) && ok(fRegion, regionKey(d)) &&
    (fStatus.length === 0 || statusOf(d).some((x) => fStatus.includes(x))) &&
    (!q || `${d.device_id} ${d.ip} ${userName(d)} ${userEmail(d)} ${hwName(d)}`.toLowerCase().includes(q.toLowerCase())));
  // v113: order the rows on screen; the counters and the selection are not touched.
  const [sortKey, setSortKey] = useState<'device' | 'version' | 'os' | 'region' | 'user' | 'last'>('last');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const sortedShown = sortRows(shown, {
    dir: sortDir,
    get: (d) => (sortKey === 'device'
      ? (hwName(d) || '')
      : sortKey === 'version'
        ? (d.app_version || '')
        : sortKey === 'os'
          ? (d.os_version || '')
          : sortKey === 'region'
            ? (regionKey(d) || '')
            : sortKey === 'user'
              ? (userName(d) || userEmail(d) || '')
              : new Date(d.last_seen).getTime()),
  });
  const onSort = (key: 'device' | 'version' | 'os' | 'region' | 'user' | 'last', next: SortDir) => {
    if (sortKey === key) setSortDir(next);
    else { setSortKey(key); setSortDir(next); }
  };

  const hasFilter = fModel.length + fOs.length + fVersion.length + fRegion.length + fStatus.length > 0 || !!q;
  const clearFilters = () => { setFModel([]); setFOs([]); setFVersion([]); setFRegion([]); setFStatus([]); setQ(''); setPicked(new Set()); };
  const reset = <T,>(set: (v: T) => void) => (v: T) => { set(v); setPicked(new Set()); };

  const chosen = [...picked].filter((id) => devices.some((d) => d.device_id === id));
  const allShown = shown.length > 0 && shown.every((d) => picked.has(d.device_id));
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const exitSelecting = () => { setPicked(new Set()); setShowNotice(false); setNotice(''); setSelecting(false); };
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
          <GroupedMultiFilter label="الموديل:" groups={modelGroups} value={fModel} onChange={reset(setFModel)} />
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">2. نفّذ إجراء على الأجهزة</h3>
          {selecting
            ? <Button size="sm" variant="outline" onClick={exitSelecting}><X className="me-1.5 h-4 w-4" />إنهاء التحديد</Button>
            : <Button size="sm" variant="outline" onClick={() => setSelecting(true)}><ListChecks className="me-1.5 h-4 w-4" />تحديد</Button>}
        </div>
        {!selecting && <p className="text-xs text-muted-foreground">اضغط «تحديد» لاختيار جهاز أو أكثر وتنفيذ إجراء عليها (إشعار أو طلب تحديث).</p>}
        {selecting && <div className={`rounded-xl border p-3 ${chosen.length ? 'border-primary/40 bg-primary/5' : 'bg-muted/30'}`}>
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
              <Button size="sm" variant="outline" disabled={busy || !chosen.length} onClick={() => onAction('mark_shared', chosen)}>
                <Users className="me-1.5 h-4 w-4" />جهاز مشترك
              </Button>
              <Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => onAction('unmark_shared', chosen)}>
                إلغاء المشاركة
              </Button>
              <Button size="sm" variant="ghost" disabled={busy || !chosen.length} onClick={() => setPicked(new Set())}>
                <X className="me-1.5 h-4 w-4" />مسح التحديد
              </Button>
            </div>
          </div>
          {showNotice && chosen.length > 0 && (
            <div className="mt-3 space-y-2 border-t pt-3">
              <label className="text-xs text-muted-foreground">نص الإشعار (يصل كإشعار حقيقي على الهاتف حتى لو كان التطبيق مغلقًا. الجهاز الذي لا يملك رمز إشعارات يظهر له الإشعار داخل التطبيق عند فتحه)</label>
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
            «طلب تحديث» يعرض للمستخدم شاشة تحديث إجبارية حتى يحدّث التطبيق. لحظر شخص بالكامل استخدم «حظر المستخدم» في صف الجهاز.
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            الجهاز الواحد لحساب واحد افتراضيًا. «جهاز مشترك» يسمح لأكثر من حساب باستخدامه (تابلت عائلي أو جهاز معمل)، و«إلغاء المشاركة» يرجّعه للقاعدة.
          </p>
        </div>}
        {msg && <p className="rounded-lg bg-emerald-50 p-2 text-xs text-emerald-700 dark:bg-emerald-950/40 dark:text-foreground">{msg}</p>}
      </section>

      {/* 3. List */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">3. الأجهزة ({shown.length}{shown.length !== devices.length ? ` من ${devices.length}` : ''})</h3>

        {/* Desktop table */}
        <div className="hidden overflow-x-auto rounded-xl border md:block">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                {selecting && <th className="w-10 p-3" />}
                <SortTh label="الجهاز" active={sortKey === 'device'} dir={sortDir} onSort={(d) => onSort('device', d)} className="p-3 text-start font-medium" />
                <SortTh label="الإصدار" active={sortKey === 'version'} dir={sortDir} onSort={(d) => onSort('version', d)} className="p-3 text-start font-medium" />
                <SortTh label="أندرويد" active={sortKey === 'os'} dir={sortDir} onSort={(d) => onSort('os', d)} className="p-3 text-start font-medium" />
                <SortTh label="المنطقة" active={sortKey === 'region'} dir={sortDir} onSort={(d) => onSort('region', d)} className="p-3 text-start font-medium" />
                <SortTh label="المستخدم" active={sortKey === 'user'} dir={sortDir} onSort={(d) => onSort('user', d)} className="p-3 text-start font-medium" />
                <SortTh label="آخر ظهور" active={sortKey === 'last'} dir={sortDir} onSort={(d) => onSort('last', d)} className="p-3 text-start font-medium" />
                <th className="p-3 text-start font-medium">الحالة</th>
                <th className="p-3 text-start font-medium" />
              </tr>
            </thead>
            <tbody>
              {sortedShown.map((d) => (
                <tr key={d.device_id} className={`border-t align-top ${picked.has(d.device_id) ? 'bg-primary/5' : ''}`}>
                  {selecting && <td className="p-3"><input type="checkbox" aria-label="تحديد الجهاز" className="h-4 w-4" checked={picked.has(d.device_id)} onChange={() => toggle(d.device_id)} /></td>}
                  <td className="whitespace-nowrap p-3" dir="ltr"><div className="font-medium">{hwName(d) || 'غير معروف'}</div><div><DeviceIdChip id={d.device_id} /></div></td>
                  <td className="whitespace-nowrap p-3" dir="ltr">{d.app_version || '—'}</td>
                  <td className="whitespace-nowrap p-3" dir="ltr">{osName(d) || '—'}</td>
                  <td className="p-3"><div>{place(d) || '—'}</div><div className="text-[11px] text-muted-foreground" dir="ltr">{d.ip}</div></td>
                  <td className="p-3">{userName(d) ? <><div>{userName(d)}</div><div className="text-[11px] text-muted-foreground" dir="ltr">{userEmail(d)}</div></> : <span className="text-muted-foreground">لم يسجّل دخول</span>}</td>
                  <td className="whitespace-nowrap p-3" title={new Date(d.last_seen).toLocaleString('ar-EG-u-nu-latn')}>{ago(d.last_seen)}</td>
                  <td className="p-3"><StatusBadges d={d} /></td>
                  <td className="p-3">
                    <Button size="sm" variant="outline" className={d.blocked ? '' : 'text-destructive'} disabled={busy} onClick={() => onBan(d)}>
                      <Ban className="me-1.5 h-4 w-4" />{d.blocked ? 'فك حظر الجهاز' : 'حظر الجهاز'}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Mobile cards */}
        <div className="space-y-2 md:hidden">
          {sortedShown.map((d) => (
            <div key={d.device_id} className={`rounded-xl border p-3 ${picked.has(d.device_id) ? 'border-primary/50 bg-primary/5' : ''}`}>
              <div className="flex items-start gap-3">
                {selecting && <input type="checkbox" aria-label="تحديد الجهاز" className="mt-1 h-5 w-5" checked={picked.has(d.device_id)} onChange={() => toggle(d.device_id)} />}
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium" dir="ltr">{hwName(d) || 'غير معروف'}</div>
                    <StatusBadges d={d} />
                  </div>
                  <div className="text-xs text-muted-foreground">إصدار {d.app_version || '—'} · أندرويد {osName(d) || '—'} · {ago(d.last_seen)}</div>
                  <div><DeviceIdChip id={d.device_id} /></div>
                  <div className="text-xs">{place(d) || '—'} <span className="text-muted-foreground" dir="ltr">({d.ip})</span></div>
                  <div className="text-xs">{userName(d) ? `${userName(d)} · ${userEmail(d)}` : <span className="text-muted-foreground">لم يسجّل دخول</span>}</div>
                  <Button size="sm" variant="outline" className={d.blocked ? '' : 'text-destructive'} disabled={busy} onClick={() => onBan(d)}>
                    <Ban className="me-1.5 h-4 w-4" />{d.blocked ? 'فك حظر الجهاز' : 'حظر الجهاز'}
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
        {shown.length === 0 && <div className="rounded-xl border p-8 text-center text-sm text-muted-foreground">لا توجد أجهزة مطابقة</div>}
      </section>
      <AlertDialog open={!!confirmDev} onOpenChange={(o) => { if (!o) setConfirmDev(null); }}>
        <AlertDialogContent dir="rtl">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmDev?.blocked ? 'فك حظر هذا الجهاز؟' : 'حظر هذا الجهاز؟'}</AlertDialogTitle>
            <AlertDialogDescription className="space-y-2 text-start">
              <span className="block">{confirmDev?.blocked ? 'سيتمكن الجهاز من استخدام التطبيق مرة أخرى.' : 'سيُحظر الجهاز نفسه (وليس حساب المستخدم): أي حساب يفتح التطبيق عليه ستظهر له شاشة الحظر.'}</span>
              {confirmDev && <span className="block font-medium text-foreground" dir="ltr">{hwName(confirmDev) || 'Unknown'} · <span className="font-mono">{confirmDev.device_id}</span></span>}
              {confirmDev && userName(confirmDev) && <span className="block text-xs">آخر مستخدم: {userName(confirmDev)}</span>}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 sm:flex-row-reverse sm:justify-start">
            <AlertDialogAction
              className={confirmDev?.blocked ? '' : 'bg-destructive text-white hover:bg-destructive/90'}
              onClick={() => { if (confirmDev) void onAction(confirmDev.blocked ? 'unblock' : 'block', [confirmDev.device_id]); setConfirmDev(null); }}
            >
              {confirmDev?.blocked ? 'فك الحظر' : 'حظر الجهاز'}
            </AlertDialogAction>
            <AlertDialogCancel>إلغاء</AlertDialogCancel>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
