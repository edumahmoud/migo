'use client';

import { useMemo, useState } from 'react';
import { Search, GraduationCap, TrendingUp, CalendarCheck, ClipboardCheck, type LucideIcon } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import UserAvatar from '@/components/shared/user-avatar';
import type { UserProfile, Subject, Score, Quiz } from '@/lib/types';

interface Sub { id: string; assignment_id: string; status: string; submitted_at?: string; graded_at?: string | null }
interface Asg { id: string; teacher_id?: string; subject_id: string | null }
interface Lsn { id: string; subject_id: string; status: string; created_by: string }
interface TeacherBase { teacher: UserProfile; subjectCount: number; studentCount: number; avgPerformance: number; avgAttendance: number; atRiskCount: number }

interface Props {
  teachers: TeacherBase[];
  subjects: Subject[];
  quizzes: Quiz[];
  scores: Score[];
  assignments: Asg[];
  submissions: Sub[];
  lessons: Lsn[];
}

type SortKey = 'index' | 'score' | 'students' | 'backlog';
const pct = (n: number) => `${Math.round(n)}%`;
const avg = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

const KPI_TONES = {
  sky: { card: 'border-sky-100/50', tile: 'bg-sky-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', icon: 'text-sky-600', value: 'text-sky-800 dark:text-foreground' },
  teal: { card: 'border-teal-100/50', tile: 'bg-teal-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', icon: 'text-teal-600', value: 'text-teal-700 dark:text-foreground' },
  violet: { card: 'border-violet-100/50', tile: 'bg-violet-50 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm', icon: 'text-violet-600', value: 'text-violet-700 dark:text-foreground' },
  emerald: { card: 'border-emerald-100/50', tile: 'bg-emerald-50 dark:bg-emerald-500/15', icon: 'text-emerald-600', value: 'text-emerald-700 dark:text-foreground' },
} as const;

const Kpi = ({ title, value, sub, tone, Icon }: { title: string; value: string; sub?: string; tone: keyof typeof KPI_TONES; Icon: LucideIcon }) => {
  const c = KPI_TONES[tone];
  return (
    <Card className={`${c.card} shadow-sm`}>
      <CardContent className="p-3">
        <div className="flex items-center gap-2">
          <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${c.tile}`}>
            <Icon className={`h-4 w-4 ${c.icon}`} />
          </div>
          <div className="min-w-0">
            <p className={`text-xl font-bold ${c.value}`}>{value}</p>
            <p className="text-[10px] text-muted-foreground">{title}</p>
            {sub && <p className="text-[10px] text-muted-foreground">{sub}</p>}
          </div>
        </div>
      </CardContent>
    </Card>
  );
};

/**
 * Overall teacher performance for the admin. Four plain groups, each from data the platform already has:
 * outcomes (students' quiz results), engagement (attendance), responsiveness (grading rate, backlog, turnaround),
 * and activity (courses, lessons, quizzes, assignments). The general index is the simple average of the
 * outcome, attendance and grading-rate figures that exist for that teacher. There are no student ratings in AttenDo.
 */
export default function AdminTeacherPerformance({ teachers, subjects, quizzes, scores, assignments, submissions, lessons }: Props) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<SortKey>('index');

  const rows = useMemo(() => {
    return teachers.map((b) => {
      const id = b.teacher.id;
      const subjectIds = new Set(subjects.filter((s) => s.teacher_id === id).map((s) => s.id));
      const tLessons = lessons.filter((l) => l.created_by === id || subjectIds.has(l.subject_id));
      const published = tLessons.filter((l) => l.status === 'published').length;
      const tQuizzes = quizzes.filter((x) => x.user_id === id || (x.subject_id && subjectIds.has(x.subject_id)));
      const quizIds = new Set(tQuizzes.map((x) => x.id));
      const tScores = scores.filter((s) => quizIds.has(s.quiz_id));
      const quizAvg = avg(tScores.map((s) => (s.total > 0 ? (s.score / s.total) * 100 : 0)));
      const tAsg = assignments.filter((a) => a.teacher_id === id || (a.subject_id && subjectIds.has(a.subject_id)));
      const asgIds = new Set(tAsg.map((a) => a.id));
      const tSubs = submissions.filter((s) => asgIds.has(s.assignment_id));
      const graded = tSubs.filter((s) => s.status === 'graded' || s.status === 'returned').length;
      const backlog = tSubs.length - graded;
      const gradingRate = tSubs.length ? (graded / tSubs.length) * 100 : null;
      const turnaround = avg(
        tSubs
          .filter((s) => s.graded_at && s.submitted_at)
          .map((s) => (new Date(s.graded_at as string).getTime() - new Date(s.submitted_at as string).getTime()) / 86400000)
          .filter((d) => d >= 0),
      );
      const hasStudents = b.studentCount > 0;
      const parts = [hasStudents ? b.avgPerformance : null, hasStudents ? b.avgAttendance : null, gradingRate].filter((x): x is number => x !== null);
      const index = avg(parts);
      return { ...b, lessons: tLessons.length, published, quizzes: tQuizzes.length, assignments: tAsg.length, subs: tSubs.length, graded, backlog, gradingRate, turnaround, quizAvg, index };
    });
  }, [teachers, subjects, quizzes, scores, assignments, submissions, lessons]);

  const total = useMemo(() => {
    const withStudents = rows.filter((r) => r.studentCount > 0);
    const subs = rows.reduce((a, r) => a + r.subs, 0);
    const graded = rows.reduce((a, r) => a + r.graded, 0);
    return {
      teachers: rows.length,
      active: rows.filter((r) => r.subjectCount > 0).length,
      score: avg(withStudents.map((r) => r.avgPerformance)),
      attendance: avg(withStudents.map((r) => r.avgAttendance)),
      gradingRate: subs ? (graded / subs) * 100 : null,
      backlog: rows.reduce((a, r) => a + r.backlog, 0),
      turnaround: avg(rows.map((r) => r.turnaround).filter((x): x is number => x !== null)),
    };
  }, [rows]);

  const shown = useMemo(() => {
    const k = q.trim().toLowerCase();
    const f = rows.filter((r) => !k || r.teacher.name.toLowerCase().includes(k) || (r.teacher.email || '').toLowerCase().includes(k));
    const v = (r: (typeof rows)[number]) => (sort === 'index' ? r.index ?? -1 : sort === 'score' ? (r.studentCount ? r.avgPerformance : -1) : sort === 'students' ? r.studentCount : r.backlog);
    return [...f].sort((a, b) => v(b) - v(a));
  }, [rows, q, sort]);

  const dash = '—';
  return (
    <div dir="rtl" className="space-y-5">
      <div>
        <h3 className="text-base font-bold">الأداء الإجمالي للمعلمين</h3>
        <p className="text-xs text-muted-foreground">
          النتائج (نتائج اختبارات الطلاب)، المتابعة (حضور الطلاب)، الاستجابة (نسبة تصحيح التسليمات)، والنشاط (مقررات ودروس واختبارات وتكليفات).
          المؤشر العام = متوسط نتائج الطلاب والحضور ونسبة التصحيح لكل معلم، بدون تقييمات الطلاب لأنها غير موجودة في المنصة.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi tone="teal" Icon={GraduationCap} title="المعلمون" value={String(total.teachers)} sub={`${total.active} عندهم مقرر`} />
        <Kpi tone="sky" Icon={TrendingUp} title="متوسط نتائج الطلاب" value={total.score === null ? dash : pct(total.score)} sub="عبر كل المعلمين" />
        <Kpi tone="violet" Icon={CalendarCheck} title="متوسط حضور الطلاب" value={total.attendance === null ? dash : pct(total.attendance)} />
        <Kpi
          tone="emerald"
          Icon={ClipboardCheck}
          title="نسبة التصحيح"
          value={total.gradingRate === null ? dash : pct(total.gradingRate)}
          sub={`${total.backlog} تسليم لم يُصحَّح بعد${total.turnaround === null ? '' : ` · متوسط الرد ${total.turnaround.toFixed(1)} يوم`}`}
        />
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="بحث باسم المعلم أو بريده" className="h-10 pe-9" />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className="h-10 rounded-lg border border-sky-100/50 bg-background px-3 text-sm" aria-label="ترتيب">
          <option value="index">ترتيب: المؤشر العام</option>
          <option value="score">ترتيب: نتائج الطلاب</option>
          <option value="students">ترتيب: عدد الطلاب</option>
          <option value="backlog">ترتيب: التصحيح المتأخر</option>
        </select>
      </div>

      <div className="hidden overflow-x-auto rounded-xl border border-sky-100/50 shadow-sm md:block">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="bg-sky-50/60 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm text-xs text-sky-800 dark:text-foreground">
            <tr>
              {['المعلم', 'المؤشر العام', 'مقررات', 'طلاب', 'نتائج الطلاب', 'الحضور', 'دروس (منشور)', 'اختبارات', 'تكليفات', 'نسبة التصحيح', 'متأخر', 'متوسط الرد'].map((h) => (
                <th key={h} className="p-3 text-start font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.teacher.id} className="border-t border-gray-100 dark:border-gray-800/60 align-middle hover:bg-gray-50/50 dark:hover:bg-gray-900/20 transition-colors">
                <td className="p-3">
                  <div className="flex items-center gap-2">
                    <UserAvatar name={r.teacher.name} avatarUrl={r.teacher.avatar_url} size="sm" />
                    <span className="font-medium">{r.teacher.name}</span>
                  </div>
                </td>
                <td className="p-3">
                  {r.index === null ? dash : (
                    <div className="flex items-center gap-2"><Progress value={Math.round(r.index)} className="h-1.5 w-14" /><span className="font-bold">{pct(r.index)}</span></div>
                  )}
                </td>
                <td className="p-3">{r.subjectCount}</td>
                <td className="p-3">{r.studentCount}</td>
                <td className="p-3">{r.studentCount ? pct(r.avgPerformance) : dash}</td>
                <td className="p-3">{r.studentCount ? pct(r.avgAttendance) : dash}</td>
                <td className="p-3">{r.lessons} ({r.published})</td>
                <td className="p-3">{r.quizzes}</td>
                <td className="p-3">{r.assignments}</td>
                <td className="p-3">{r.gradingRate === null ? dash : pct(r.gradingRate)}</td>
                <td className={`p-3 ${r.backlog > 0 ? 'font-medium text-rose-600' : ''}`}>{r.backlog}</td>
                <td className="p-3">{r.turnaround === null ? dash : `${r.turnaround.toFixed(1)} يوم`}</td>
              </tr>
            ))}
            {shown.length === 0 && <tr><td colSpan={12} className="p-6 text-center text-muted-foreground">لا يوجد معلمون</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="space-y-2 md:hidden">
        {shown.map((r) => (
          <div key={r.teacher.id} className="rounded-xl border border-gray-100 dark:border-gray-800/60 p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2"><UserAvatar name={r.teacher.name} avatarUrl={r.teacher.avatar_url} size="sm" /><span className="truncate font-medium">{r.teacher.name}</span></div>
              <span className="text-base font-bold">{r.index === null ? dash : pct(r.index)}</span>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>مقررات: {r.subjectCount} · طلاب: {r.studentCount}</span>
              <span>نتائج: {r.studentCount ? pct(r.avgPerformance) : dash} · حضور: {r.studentCount ? pct(r.avgAttendance) : dash}</span>
              <span>دروس: {r.lessons} ({r.published}) · اختبارات: {r.quizzes}</span>
              <span>تكليفات: {r.assignments} · تصحيح: {r.gradingRate === null ? dash : pct(r.gradingRate)}</span>
              <span className={r.backlog > 0 ? 'font-medium text-rose-600' : ''}>متأخر: {r.backlog}</span>
              <span>متوسط الرد: {r.turnaround === null ? dash : `${r.turnaround.toFixed(1)} يوم`}</span>
            </div>
          </div>
        ))}
        {shown.length === 0 && <p className="p-6 text-center text-muted-foreground">لا يوجد معلمون</p>}
      </div>
    </div>
  );
}
