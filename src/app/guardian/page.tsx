'use client';

import { useCallback, useEffect, useState } from 'react';
import { BrandLogo } from '@/components/shared/brand-logo';

/**
 * The guardian page: one page, three answers.
 *
 * Public by design — a guardian has no platform account. They log in with the
 * code + password the student received, and everything they can see is in this
 * page: attendance, performance, and whether the student needs follow-up.
 * No money, no contact details, no lesson content, no quiz questions, and no
 * links out of the page.
 */

type Lang = 'ar' | 'en';

interface Absence { subject: string; lecture: string; date: string | null }
interface SubjectLine {
  subject: string;
  percent: number | null;
  letter: string | null;
  last_quiz: { title: string; score: number; max: number; date: string | null } | null;
}
type Reason =
  | { kind: 'absence'; subject: string; consecutive: number; last_lecture: string | null; last_lecture_date: string | null }
  | { kind: 'subject'; subject: string; percent: number }
  | { kind: 'inactivity'; days: number };
interface Overview {
  student: { name: string };
  attendance: { lectures_total: number; lectures_attended: number; percent: number | null; absences: Absence[]; last_absence: Absence | null };
  performance: { overall_percent: number | null; letter: string | null; subjects: SubjectLine[] };
  followup: { status: 'no_data' | 'fine' | 'needs_followup'; reasons: Reason[] };
}

const T = {
  ar: {
    dir: 'rtl' as const,
    title: 'حساب ولي الأمر',
    subtitle: 'متابعة الحضور والأداء دون حساب في المنصة',
    code: 'رمز ولي الأمر',
    password: 'كلمة المرور',
    login: 'دخول',
    loggingIn: 'جارٍ الدخول...',
    badLogin: 'الرمز أو كلمة المرور غير صحيحة',
    logout: 'خروج',
    loading: 'جارٍ التحميل...',
    failed: 'تعذّر تحميل البيانات. يُرجى تحديث الصفحة.',
    attendanceTitle: 'هل حضر؟',
    attendanceLine: (t: number, a: number, p: number | null) =>
      `${a} من ${t} محاضرة${p === null ? '' : ` — نسبة الحضور ${p}%`}`,
    attendanceCount: (t: number, a: number) => `${a} من ${t} محاضرة`,
    noLectures: 'لم تُسجَّل محاضرات بعد.',
    absencesTitle: 'الغياب',
    lastAbsence: 'آخر غياب',
    noAbsences: 'لا يوجد غياب مسجّل.',
    performanceTitle: 'كيف أداؤه؟',
    overall: 'المؤشر العام',
    noIndicator: 'لا توجد بيانات كافية',
    perSubject: 'التفصيل بحسب المقرر',
    lastQuiz: 'آخر اختبار',
    noQuizzes: 'لا توجد اختبارات مصححة بعد.',
    subjectNoActivity: 'لا يوجد نشاط بعد',
    followupTitle: 'هل يحتاج متابعة؟',
    yes: 'نعم',
    no: 'لا',
    noData: 'لا توجد بيانات كافية للحكم.',
    noReasons: 'لا يوجد ما يستدعي المتابعة حاليًا.',
    reasonAbsence: (n: number, s: string) =>
      n === 2 ? `تغيَّب عن المحاضرتين الأخيرتين في ${s}` : `تغيَّب عن آخر ${n} محاضرات في ${s}`,
    reasonSubject: (s: string, p: number) => `${s}: المؤشر ${p}%`,
    reasonInactivity: (d: number) => `لا يوجد نشاط منذ ${d} أيام`,
    langToggle: 'English',
    note: 'هذه الصفحة للعرض فقط. للتجديد أو التعطيل يُرجى التواصل مع الطالب أو المعلم.',
  },
  en: {
    dir: 'ltr' as const,
    title: 'Guardian account',
    subtitle: 'Attendance and performance, without a platform account',
    code: 'Guardian code',
    password: 'Password',
    login: 'Sign in',
    loggingIn: 'Signing in...',
    badLogin: 'Wrong code or password',
    logout: 'Sign out',
    loading: 'Loading...',
    failed: 'Could not load the data. Try refreshing the page.',
    attendanceTitle: 'Attended?',
    attendanceLine: (t: number, a: number, p: number | null) =>
      `${a} of ${t} lectures${p === null ? '' : ` — ${p}% attendance`}`,
    attendanceCount: (t: number, a: number) => `${a} of ${t} lectures`,
    subjectNoActivity: 'No activity yet',
    noReasons: 'Nothing needs follow-up right now.',
    noLectures: 'No lectures recorded yet.',
    absencesTitle: 'Absences',
    lastAbsence: 'Last absence',
    noAbsences: 'No absences recorded.',
    performanceTitle: 'How is he doing?',
    overall: 'Overall indicator',
    noIndicator: 'Not enough data',
    perSubject: 'By course',
    lastQuiz: 'Last quiz',
    noQuizzes: 'No graded quizzes yet.',
    followupTitle: 'Needs follow-up?',
    yes: 'Yes',
    no: 'No',
    noData: 'Not enough data to judge.',
    reasonAbsence: (n: number, s: string) => `Missed the last ${n} lectures in ${s}`,
    reasonSubject: (s: string, p: number) => `${s}: indicator ${p}%`,
    reasonInactivity: (d: number) => `No activity for ${d} days`,
    langToggle: 'العربية',
    note: 'View only. For a reset or to disable access, talk to the student or the teacher.',
  },
} as const;

function fmtDate(iso: string | null, lang: Lang): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(lang === 'ar' ? 'ar-EG' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`flex flex-col rounded-2xl border border-sky-100 bg-white p-4 shadow-sm ${className}`}>
      {children}
    </section>
  );
}

export default function GuardianPage() {
  const [lang, setLang] = useState<Lang>('ar');
  const [checking, setChecking] = useState(true);
  const [authed, setAuthed] = useState(false);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [overview, setOverview] = useState<Overview | null>(null);

  const t = T[lang];

  const loadOverview = useCallback(async () => {
    const res = await fetch('/api/guardian/overview', { cache: 'no-store' });
    if (res.status === 401) {
      setAuthed(false);
      setOverview(null);
      return;
    }
    if (!res.ok) {
      setError(T[lang].failed);
      return;
    }
    const json = (await res.json()) as Overview & { success: boolean };
    setOverview(json);
    setAuthed(true);
  }, [lang]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/guardian/me', { cache: 'no-store' });
        if (cancelled) return;
        if (res.ok) {
          setAuthed(true);
          await loadOverview();
        }
      } catch {
        /* stay on the login form */
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/guardian/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, password }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) {
        setError(json.error || t.badLogin);
        return;
      }
      setPassword('');
      setAuthed(true);
      await loadOverview();
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    await fetch('/api/guardian/logout', { method: 'POST' });
    setAuthed(false);
    setOverview(null);
  };

  return (
    <div dir={t.dir} className="min-h-screen w-full overflow-x-hidden bg-gradient-to-b from-sky-50 to-white px-4 py-6 sm:px-6 lg:px-8">
      <div className="mx-auto w-full max-w-6xl">
        <header className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BrandLogo size="sm" />
            <div>
              <h1 className="text-lg font-bold text-sky-900">{t.title}</h1>
              <p className="text-xs text-slate-500">{t.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}
            className="shrink-0 rounded-lg border border-sky-200 px-2.5 py-1 text-xs font-medium text-sky-700"
          >
            {t.langToggle}
          </button>
        </header>

        {checking ? (
          <p className="py-16 text-center text-sm text-slate-500">{t.loading}</p>
        ) : !authed ? (
          <div className="mx-auto w-full max-w-sm">
            <Card>
              <form onSubmit={submit} className="space-y-3">
                <div>
                  <label htmlFor="g-code" className="mb-1 block text-xs font-medium text-slate-600">{t.code}</label>
                  <input
                    id="g-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    dir="ltr"
                    autoComplete="username"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                    placeholder="P-000000"
                  />
                </div>
                <div>
                  <label htmlFor="g-pass" className="mb-1 block text-xs font-medium text-slate-600">{t.password}</label>
                  <input
                    id="g-pass"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    dir="ltr"
                    autoComplete="current-password"
                    className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm"
                  />
                </div>
                {error && <p className="text-xs font-medium text-rose-600">{error}</p>}
                <button
                  type="submit"
                  disabled={busy || !code || !password}
                  className="w-full rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
                >
                  {busy ? t.loggingIn : t.login}
                </button>
              </form>
            </Card>
          </div>
        ) : !overview ? (
          <p className="py-16 text-center text-sm text-slate-500">{error || t.loading}</p>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <p className="truncate text-base font-semibold text-slate-800">{overview.student.name}</p>
              <button
                type="button"
                onClick={logout}
                className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-600"
              >
                {t.logout}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <Card>
                <h2 className="text-sm font-bold text-sky-900">{t.attendanceTitle}</h2>
                {overview.attendance.lectures_total === 0 ? (
                  <p className="mt-3 text-sm text-slate-400">{t.noLectures}</p>
                ) : (
                  <>
                    <div className="mt-2 flex items-baseline gap-2">
                      <span className="text-3xl font-bold tabular-nums text-slate-900">
                        {overview.attendance.percent === null ? '—' : `${overview.attendance.percent}%`}
                      </span>
                      <span className="text-xs text-slate-500">
                        {t.attendanceCount(overview.attendance.lectures_total, overview.attendance.lectures_attended)}
                      </span>
                    </div>
                    <div className="mt-3 border-t border-slate-100 pt-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t.absencesTitle}</p>
                      {overview.attendance.absences.length === 0 ? (
                        <p className="mt-1 text-xs text-emerald-700">{t.noAbsences}</p>
                      ) : (
                        <ul className="mt-1 max-h-32 space-y-1 overflow-auto">
                          {overview.attendance.absences.map((a, i) => (
                            <li key={`${a.lecture}-${i}`} className="text-xs leading-5 text-slate-700">
                              <span className="font-medium">{a.lecture}</span>
                              {a.subject ? ` · ${a.subject}` : ''}
                              {a.date ? ` · ${fmtDate(a.date, lang)}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </>
                )}
              </Card>

              <Card>
                <h2 className="text-sm font-bold text-sky-900">{t.performanceTitle}</h2>
                <div className="mt-2 flex items-baseline gap-2">
                  {overview.performance.overall_percent === null ? (
                    <span className="text-sm text-slate-400">{t.noIndicator}</span>
                  ) : (
                    <>
                      <span className="text-3xl font-bold tabular-nums text-slate-900">
                        {overview.performance.overall_percent}%
                      </span>
                      {overview.performance.letter ? (
                        <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-xs font-bold text-sky-800">
                          {overview.performance.letter}
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
                <p className="mt-1 text-[11px] text-slate-500">{t.overall}</p>
                {overview.performance.subjects.length > 0 && (
                  <div className="mt-3 border-t border-slate-100 pt-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t.perSubject}</p>
                    <ul className="mt-1 space-y-1.5">
                      {overview.performance.subjects.map((s) => (
                        <li key={s.subject} className="text-xs text-slate-700">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate font-medium">{s.subject}</span>
                            {s.percent === null ? (
                              <span className="shrink-0 text-[11px] text-slate-400">{t.subjectNoActivity}</span>
                            ) : (
                              <span className="shrink-0 tabular-nums">
                                {s.percent}%{s.letter ? ` (${s.letter})` : ''}
                              </span>
                            )}
                          </div>
                          {s.last_quiz ? (
                            <span className="block text-[11px] text-slate-500">
                              {t.lastQuiz}: {s.last_quiz.title} · {s.last_quiz.score}/{s.last_quiz.max}
                              {s.last_quiz.date ? ` · ${fmtDate(s.last_quiz.date, lang)}` : ''}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </Card>

              <Card>
                <h2 className="text-sm font-bold text-sky-900">{t.followupTitle}</h2>
                {overview.followup.status === 'no_data' ? (
                  <p className="mt-3 text-sm text-slate-400">{t.noData}</p>
                ) : overview.followup.status === 'fine' ? (
                  <>
                    <p className="mt-2 text-3xl font-bold text-emerald-700">{t.no}</p>
                    <p className="mt-1 text-[11px] text-slate-500">{t.noReasons}</p>
                  </>
                ) : (
                  <>
                    <p className="mt-2 text-3xl font-bold text-amber-700">{t.yes}</p>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {overview.followup.reasons.map((r, i) => (
                        <li key={i} className="rounded-full bg-amber-50 px-2 py-1 text-[11px] leading-4 text-amber-800">
                          {r.kind === 'absence'
                            ? t.reasonAbsence(r.consecutive, r.subject)
                            : r.kind === 'subject'
                              ? t.reasonSubject(r.subject, r.percent)
                              : t.reasonInactivity(r.days)}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </Card>
            </div>

            <p className="pt-1 text-center text-[11px] text-slate-400">{t.note}</p>
          </div>
        )}
      </div>
    </div>
  );
}
