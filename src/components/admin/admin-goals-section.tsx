'use client';

/**
 * الأهداف — a monthly target and a yearly target, each with its own progress.
 *
 * Every average on this screen is measured from real rows. When there is not
 * enough data to measure one, the screen says «مش متاح» rather than showing a
 * number nobody can defend.
 *
 * There is deliberately no "you must sell X per day": subscriptions are
 * monthly, so a whole month of sales can land on one day. What the screen shows
 * instead is how the sales actually landed so far, labelled as an average.
 */

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Save, Target, TrendingUp } from 'lucide-react';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';
import type { GoalAverages, GoalBreakdown, GoalMode, PeriodProgress, SalesRhythm } from '@/lib/goals/compute';

interface GoalsPayload {
  mode: GoalMode;
  target_revenue: number | null;
  target_students: number | null;
  target_yearly_revenue: number | null;
  target_yearly_students: number | null;
  averages: GoalAverages;
  breakdown: GoalBreakdown;
  remaining_breakdown: GoalBreakdown;
  sample_size: number;
  progress: PeriodProgress;
  yearly_breakdown: GoalBreakdown;
  yearly_remaining_breakdown: GoalBreakdown;
  yearly_progress: PeriodProgress;
  this_month: { revenue: number; sales: number; new_students: number };
  this_year: { revenue: number; sales: number; new_students: number };
  rhythm: { month: SalesRhythm; year: SalesRhythm };
}

const NA = 'مش متاح';
const money = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? NA : `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
const count = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? NA : n.toLocaleString('en-US');

function ProgressBlock({
  title,
  mode,
  progress,
  breakdown,
  remainingBreakdown,
  sampleSize,
}: {
  title: string;
  mode: GoalMode;
  progress?: PeriodProgress;
  breakdown?: GoalBreakdown;
  remainingBreakdown?: GoalBreakdown;
  sampleSize?: number;
}) {
  const unit = (n: number | null | undefined) => (mode === 'students' ? count(n) : money(n));
  const thinSample = typeof sampleSize === 'number' && sampleSize > 0 && sampleSize < 30;
  const chain = (b?: GoalBreakdown, prefix?: string) => (
    <p className="text-sm leading-7">
      {prefix && <span className="text-muted-foreground">{prefix} </span>}
      {mode === 'students' ? (
        <>
          <span className="font-mono font-bold">{count(b?.students ?? null)} طالب</span>
          {' '}→ محتاج <span className="font-mono font-bold">{count(b?.sales ?? null)}</span> بيعة
          {' '}→ <span className="font-mono font-bold">{count(b?.teachers ?? null)}</span> معلم
        </>
      ) : (
        <>
          <span className="font-mono font-bold">{money(b?.target ?? null)}</span>
          {' '}→ محتاج <span className="font-mono font-bold">{count(b?.sales ?? null)}</span> بيعة
          {' '}→ <span className="font-mono font-bold">{count(b?.students ?? null)}</span> طالب
          {' '}→ <span className="font-mono font-bold">{count(b?.teachers ?? null)}</span> معلم
        </>
      )}
    </p>
  );

  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold">{title}</p>
      {progress && progress.target > 0 ? (
        <>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-emerald-600 transition-all" style={{ width: `${Math.min(progress.percent, 100)}%` }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              تحقق <span className="font-mono font-bold text-foreground">{unit(progress.achieved)}</span>
              {' '}من <span className="font-mono">{unit(progress.target)}</span>
              {' '}(<span className="font-mono">{progress.percent}%</span>)
            </span>
            <span>
              الباقي <span className="font-mono font-bold text-foreground">{unit(progress.remaining)}</span>
              {' '}— فاضل <span className="font-mono">{progress.daysLeft}</span> يوم
            </span>
          </div>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">مفيش هدف محدد — اكتب الرقم فوق واحفظ.</p>
      )}

      {progress && progress.target > 0 && (
        <div className="space-y-1 rounded-lg border bg-background/60 px-3 py-2">
          {chain(breakdown, 'الهدف الكامل:')}
          {progress.remaining > 0 && remainingBreakdown && chain(remainingBreakdown, 'الباقي منه:')}
          <p className="text-[10px] leading-4 text-muted-foreground">
            الأرقام دي مكافئات للهدف{progress.remaining > 0 ? ' وللمتبقي منه' : ''} — مش عدد بيوع حصل فعلاً.
            {thinSample
              ? ` والطلاب والمعلمين تقديرات سيناريو، لأن المتوسطات محسوبة على ${sampleSize} بيعة بس.`
              : ' والطلاب والمعلمين تقديرات على متوسطاتك الحالية.'}
          </p>
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        الإيراد المتوقع من البيوع: <span className="font-mono">{money(breakdown?.expectedRevenue ?? null)}</span>
      </p>
    </div>
  );
}

export default function AdminGoalsSection() {
  const [data, setData] = useState<GoalsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<GoalMode>('revenue');
  const [revenue, setRevenue] = useState('');
  const [students, setStudents] = useState('');
  const [yearlyRevenue, setYearlyRevenue] = useState('');
  const [yearlyStudents, setYearlyStudents] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/goals', { headers: await getCachedAuthHeaders() });
      const d = await res.json();
      if (!d?.success) return;
      setData(d as GoalsPayload);
      setMode(d.mode === 'students' ? 'students' : 'revenue');
      setRevenue(d.target_revenue != null ? String(d.target_revenue) : '');
      setStudents(d.target_students != null ? String(d.target_students) : '');
      setYearlyRevenue(d.target_yearly_revenue != null ? String(d.target_yearly_revenue) : '');
      setYearlyStudents(d.target_yearly_students != null ? String(d.target_yearly_students) : '');
    } catch {
      // Leave the empty state on screen.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/admin/goals', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({
          mode,
          revenue: revenue === '' ? null : Number(revenue),
          students: students === '' ? null : Number(students),
          yearly_revenue: yearlyRevenue === '' ? null : Number(yearlyRevenue),
          yearly_students: yearlyStudents === '' ? null : Number(yearlyStudents),
        }),
      });
      const d = await res.json();
      if (!d?.success) throw new Error(d?.error || 'save_failed');
      toast.success('تم حفظ الأهداف');
      await load();
    } catch {
      toast.error('تعذر حفظ الأهداف');
    } finally {
      setSaving(false);
    }
  };

  const averages = data?.averages;
  const monthRhythm = data?.rhythm?.month;
  const yearRhythm = data?.rhythm?.year;

  const rhythmLine = (label: string, r?: SalesRhythm) => {
    if (!r || r.sales === 0) return `${label}: مفيش مبيعات مسجلة بعد.`;
    const base = `${label}: ${r.sales} بيعة في ${r.activeDays} يوم من ${r.elapsedDays} يوم فاتوا`;
    if (r.thinData) return `${base} — البيانات لسه قليلة، فمفيش معدل معتمد.`;
    return `${base} — متوسط حوالي ${r.perWeek} بيعة في الأسبوع (متوسط فعلي من بياناتك، مش التزام يومي).`;
  };

  return (
    <div className="space-y-4" dir="rtl">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Target className="h-5 w-5 text-sky-700 dark:text-foreground" />
          الأهداف
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          هدف شهري وهدف سنوي، وكل واحد بتقدمه لوحده — والتحويل لبيوع وطلاب ومعلمين من أرقامك الحقيقية.
        </p>
      </div>

      <Card className="gap-3 py-4">
        <CardHeader className="px-4 pb-0">
          <CardTitle className="text-sm font-semibold">نوع الهدف</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 px-4">
          <div className="flex flex-wrap gap-2">
            {([
              { id: 'revenue' as GoalMode, label: 'هدف مبلغ (ج.م)' },
              { id: 'students' as GoalMode, label: 'هدف عدد طلاب' },
            ]).map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={mode === opt.id}
                onClick={() => setMode(opt.id)}
                disabled={saving || loading}
                className={`rounded-lg border px-3 py-2 text-sm transition-colors ${
                  mode === opt.id ? 'border-primary bg-primary text-primary-foreground' : 'bg-background hover:bg-muted'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {mode === 'revenue' ? (
              <>
                <label className="min-w-0">
                  <span className="text-[10px] font-medium text-muted-foreground">الهدف الشهري (ج.م)</span>
                  <Input type="number" min={0} step="100" dir="ltr" value={revenue}
                    onChange={(e) => setRevenue(e.target.value)} className="mt-1 h-9 text-sm" disabled={saving || loading} />
                </label>
                <label className="min-w-0">
                  <span className="text-[10px] font-medium text-muted-foreground">الهدف السنوي (ج.م)</span>
                  <Input type="number" min={0} step="1000" dir="ltr" value={yearlyRevenue}
                    onChange={(e) => setYearlyRevenue(e.target.value)} className="mt-1 h-9 text-sm" disabled={saving || loading} />
                </label>
              </>
            ) : (
              <>
                <label className="min-w-0">
                  <span className="text-[10px] font-medium text-muted-foreground">الهدف الشهري (طلاب)</span>
                  <Input type="number" min={0} step="1" dir="ltr" value={students}
                    onChange={(e) => setStudents(e.target.value)} className="mt-1 h-9 text-sm" disabled={saving || loading} />
                </label>
                <label className="min-w-0">
                  <span className="text-[10px] font-medium text-muted-foreground">الهدف السنوي (طلاب)</span>
                  <Input type="number" min={0} step="1" dir="ltr" value={yearlyStudents}
                    onChange={(e) => setYearlyStudents(e.target.value)} className="mt-1 h-9 text-sm" disabled={saving || loading} />
                </label>
              </>
            )}
          </div>

          <div>
            <Button
              type="button"
              size="sm"
              className="h-9 gap-1.5 bg-sky-600 text-white hover:bg-sky-700 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              onClick={save}
              disabled={saving || loading}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              حفظ
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className="gap-3 py-4">
        <CardHeader className="px-4 pb-0">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-foreground" />
            تقدم الهدف الشهري
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 px-4">
          <ProgressBlock
            title="هذا الشهر"
            mode={mode}
            progress={data?.progress}
            breakdown={data?.breakdown}
            remainingBreakdown={data?.remaining_breakdown}
            sampleSize={data?.sample_size}
          />
          <p className="text-[11px] leading-5 text-muted-foreground border-t pt-2">{rhythmLine('إيقاع مبيعات الشهر', monthRhythm)}</p>
        </CardContent>
      </Card>

      <Card className="gap-3 py-4">
        <CardHeader className="px-4 pb-0">
          <CardTitle className="text-sm font-semibold flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-sky-600 dark:text-foreground" />
            تقدم الهدف السنوي
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 px-4">
          <ProgressBlock
            title="هذا العام"
            mode={mode}
            progress={data?.yearly_progress}
            breakdown={data?.yearly_breakdown}
            remainingBreakdown={data?.yearly_remaining_breakdown}
            sampleSize={data?.sample_size}
          />
          <p className="text-[11px] leading-5 text-muted-foreground border-t pt-2">{rhythmLine('إيقاع مبيعات السنة', yearRhythm)}</p>
        </CardContent>
      </Card>

      <Card className="gap-3 py-4">
        <CardHeader className="px-4 pb-0">
          <CardTitle className="text-sm font-semibold">المتوسطات المستخدمة</CardTitle>
        </CardHeader>
        <CardContent className="px-4">
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {[
              { label: 'متوسط صافي ربح المنصة لكل بيعة', value: money(averages?.platformPerSale ?? null) },
              { label: 'متوسط عدد الكورسات لكل طالب', value: count(averages?.coursesPerStudent ?? null) },
              { label: 'متوسط عدد الطلاب لكل معلم', value: count(averages?.studentsPerTeacher ?? null) },
              { label: 'متوسط سعر الكورس', value: money(averages?.coursePrice ?? null) },
            ].map((row) => (
              <div key={row.label} className="flex items-center justify-between rounded-lg border bg-background/60 px-3 py-2">
                <dt className="text-xs text-muted-foreground">{row.label}</dt>
                <dd className="font-mono text-sm font-semibold tabular-nums">{row.value}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-2 text-[10px] leading-4 text-muted-foreground">
            المتوسط اللي مالوش بيانات كفاية بيظهر «مش متاح»، وكل رقم معتمد عليه بيبقى «مش متاح» كمان — مفيش أرقام مخترعة.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
