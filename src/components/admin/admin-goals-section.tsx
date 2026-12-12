'use client';

/**
 * الأهداف — the monthly goal, and the arithmetic that turns it into sales,
 * students and teachers.
 *
 * Every average on this screen is measured from real rows. When there is not
 * enough data to measure one, the screen says «مش متاح» rather than showing a
 * number nobody can defend.
 */

import { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, Save, Target, TrendingUp } from 'lucide-react';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';
import type { GoalAverages, GoalBreakdown, GoalMode, MonthProgress } from '@/lib/goals/compute';

interface GoalsPayload {
  mode: GoalMode;
  target_revenue: number | null;
  target_students: number | null;
  averages: GoalAverages;
  breakdown: GoalBreakdown;
  progress: MonthProgress;
  this_month: { revenue: number; sales: number; new_students: number };
}

const NA = 'مش متاح';
const money = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? NA : `${n.toLocaleString('en-US', { maximumFractionDigits: 2 })} ج.م`;
const count = (n: number | null | undefined) =>
  n === null || n === undefined || !Number.isFinite(n) ? NA : n.toLocaleString('en-US');

export default function AdminGoalsSection() {
  const [data, setData] = useState<GoalsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<GoalMode>('revenue');
  const [revenue, setRevenue] = useState('');
  const [students, setStudents] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/goals', { headers: await getCachedAuthHeaders() });
      const d = await res.json();
      if (!d?.success) return;
      setData(d as GoalsPayload);
      setMode(d.mode === 'students' ? 'students' : 'revenue');
      setRevenue(d.target_revenue != null ? String(d.target_revenue) : '');
      setStudents(d.target_students != null ? String(d.target_students) : '');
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
          revenue: mode === 'revenue' ? Number(revenue) || 0 : data?.target_revenue ?? null,
          students: mode === 'students' ? Number(students) || 0 : data?.target_students ?? null,
        }),
      });
      const d = await res.json();
      if (!d?.success) throw new Error(d?.error || 'save_failed');
      toast.success('تم حفظ الهدف');
      await load();
    } catch {
      toast.error('تعذر حفظ الهدف');
    } finally {
      setSaving(false);
    }
  };

  const breakdown = data?.breakdown;
  const progress = data?.progress;
  const averages = data?.averages;

  return (
    <div className="space-y-4" dir="rtl">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Target className="h-5 w-5 text-sky-700 dark:text-foreground" />
          الأهداف
        </h2>
        <p className="text-xs text-muted-foreground mt-1">
          حدّد هدف الشهر، والشاشة تحوّله لعدد بيوع وطلاب ومعلمين من أرقامك الحقيقية.
        </p>
      </div>

      {/* Goal mode + target */}
      <Card className="gap-3 py-4">
        <CardHeader className="px-4 pb-0">
          <CardTitle className="text-sm font-semibold">هدف الشهر</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 px-4">
          <div className="flex flex-wrap gap-2">
            {([
              { id: 'revenue' as GoalMode, label: 'هدف مبلغ شهري (ج.م)' },
              { id: 'students' as GoalMode, label: 'هدف عدد طلاب شهري' },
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

          <div className="flex flex-wrap items-end gap-2">
            {mode === 'revenue' ? (
              <label className="min-w-[10rem] flex-1 max-w-[16rem]">
                <span className="text-[10px] font-medium text-muted-foreground">المبلغ المستهدف (ج.م)</span>
                <Input
                  type="number"
                  min={0}
                  step="100"
                  dir="ltr"
                  value={revenue}
                  onChange={(e) => setRevenue(e.target.value)}
                  className="mt-1 h-9 text-sm"
                  disabled={saving || loading}
                />
              </label>
            ) : (
              <label className="min-w-[10rem] flex-1 max-w-[16rem]">
                <span className="text-[10px] font-medium text-muted-foreground">عدد الطلاب المستهدف</span>
                <Input
                  type="number"
                  min={0}
                  step="1"
                  dir="ltr"
                  value={students}
                  onChange={(e) => setStudents(e.target.value)}
                  className="mt-1 h-9 text-sm"
                  disabled={saving || loading}
                />
              </label>
            )}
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

      {/* Progress */}
      {progress && progress.target > 0 && (
        <Card className="gap-3 py-4">
          <CardHeader className="px-4 pb-0">
            <CardTitle className="text-sm font-semibold flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-foreground" />
              تقدم الشهر
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 px-4">
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-emerald-600 transition-all"
                style={{ width: `${Math.min(progress.percent, 100)}%` }}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                تحقق <span className="font-mono font-bold text-foreground">{mode === 'students' ? count(progress.achieved) : money(progress.achieved)}</span>
                {' '}من <span className="font-mono">{mode === 'students' ? count(progress.target) : money(progress.target)}</span>
                {' '}(<span className="font-mono">{progress.percent}%</span>)
              </span>
              <span>
                الباقي <span className="font-mono font-bold text-foreground">{mode === 'students' ? count(progress.remaining) : money(progress.remaining)}</span>
                {' '}— فاضل <span className="font-mono">{progress.daysLeft}</span> يوم
                {progress.perDay !== null && (
                  <> — محتاج <span className="font-mono font-bold text-foreground">{mode === 'students' ? count(progress.perDay) : money(progress.perDay)}</span> في اليوم</>
                )}
              </span>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Breakdown */}
      <Card className="gap-3 py-4">
        <CardHeader className="px-4 pb-0">
          <CardTitle className="text-sm font-semibold">الحساب بالتفصيل</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 px-4">
          <p className="text-sm leading-7">
            عايز{' '}
            <span className="font-mono font-bold">
              {mode === 'students' ? `${count(breakdown?.students ?? null)} طالب` : money(breakdown?.target ?? null)}
            </span>
            {' '}→ محتاج{' '}
            <span className="font-mono font-bold">{count(breakdown?.sales ?? null)}</span> بيعة
            {' '}→ <span className="font-mono font-bold">{count(breakdown?.students ?? null)}</span> طالب
            {' '}→ <span className="font-mono font-bold">{count(breakdown?.teachers ?? null)}</span> معلم
          </p>
          <p className="text-xs text-muted-foreground">
            الإيراد المتوقع من البيوع: <span className="font-mono">{money(breakdown?.expectedRevenue ?? null)}</span>
          </p>
        </CardContent>
      </Card>

      {/* The averages behind it */}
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
