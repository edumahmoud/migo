'use client';

/**
 * Admin screen «المنح والتفعيل».
 *
 * Three blocks, one per tab so nothing sits on top of anything else:
 *   1. a manual grant: paste one or many student codes, look the course up by its
 *      join code, confirm in a dialog, then read the per-student result;
 *   2. the queue of seats a teacher added by hand to a PAID course — no order, no
 *      payment, so they wait for approval here;
 *   3. the paid manual-activation requests (their own panel).
 *
 * Every action answers in a dialog, not a toast: a grant touches a student's
 * access and the administrator needs to read what happened, not watch it fade.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Check, X, ClipboardList, Gift, Search, Users, AlertTriangle, Coins } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import AdminManualActivationPanel from '@/components/admin/admin-manual-activation-panel';
import AdminCoinsSection from '@/components/admin/admin-coins-section';
import { useCoinsEnabled } from '@/lib/use-coins-enabled';
import { GRANTS_SECTION_TITLE } from '@/lib/admin/sections';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { parseStudentCodes, grantExpiryFor, normalizeDigits, arabicDigits, type GrantDurationUnit } from '@/lib/enrollment/grant-lifecycle';
import {

  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';

/** Grant dates read in the same Arabic format the student sees on their course card. */
function formatGrantDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : d.toLocaleDateString('ar-EG');
}

interface PendingEnrollment {
  id: string;
  student_id: string;
  student_name: string;
  subject_id: string;
  subject_name: string;
  teacher_name: string;
  requested_at: string | null;
}

interface GrantCourse {
  id: string;
  name: string;
  price: number;
  currency: string;
  teacher_name: string | null;
}

interface ResolvedStudent {
  code: string;
  /** found = may be granted; ineligible = already paid; already = already granted. */
  status: 'found' | 'not_found' | 'ineligible' | 'already';
  name: string | null;
}

interface GrantOutcome {
  student_code: string;
  status: 'granted' | 'not_found' | 'already' | 'ineligible' | 'failed';
  student_name: string | null;
  error?: string;
}

export default function AdminPendingEnrollmentsSection() {
  const { t, locale } = useTranslations();
  // The Coins tab appears only where the feature is enabled; the three grant tabs stay as they are.
  const coinsEnabled = useCoinsEnabled();

  const [rows, setRows] = useState<PendingEnrollment[]>([]);
  const [activationCount, setActivationCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [courseCode, setCourseCode] = useState('');
  const [course, setCourse] = useState<GrantCourse | null>(null);
  const [courseBusy, setCourseBusy] = useState(false);

  const [codesText, setCodesText] = useState('');
  const [resolved, setResolved] = useState<ResolvedStudent[]>([]);
  const [resolving, setResolving] = useState(false);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [granting, setGranting] = useState(false);
  const [grantResult, setGrantResult] = useState<{ expiresAt: string; outcomes: GrantOutcome[] } | null>(null);

  const [reviewTarget, setReviewTarget] = useState<{ row: PendingEnrollment; action: 'approve' | 'reject' } | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewDone, setReviewDone] = useState<{ ok: boolean; message: string } | null>(null);

  const [durationUnit, setDurationUnit] = useState<GrantDurationUnit>('month');
  const [durationDays, setDurationDays] = useState('30');
  const duration = useMemo(
    () => (durationUnit === 'days' ? { unit: 'days' as const, days: Number(durationDays) } : { unit: durationUnit }),
    [durationUnit, durationDays],
  );

  const codes = useMemo(() => parseStudentCodes(codesText), [codesText]);
  const foundStudents = useMemo(() => resolved.filter((s) => s.status === 'found'), [resolved]);
  const missingStudents = useMemo(() => resolved.filter((s) => s.status === 'not_found'), [resolved]);
  // A student who already holds the seat is never granted it: paid stays paid, a grant is not renewed by accident.
  const blockedStudents = useMemo(
    () => resolved.filter((s) => s.status === 'ineligible' || s.status === 'already'),
    [resolved],
  );
  const expiresPreview = useMemo(() => grantExpiryFor(new Date(), duration), [duration]);
  const periodLabel = useMemo(() => {
    if (durationUnit === 'year') return t('pendingEnrollments.grant.durationYear');
    if (durationUnit === 'days') {
      const days = Number(durationDays) || 0;
      return t('pendingEnrollments.grant.periodDays', {
        count: days,
        num: locale.startsWith('ar') ? arabicDigits(String(days)) : String(days),
      });
    }
    return t('pendingEnrollments.grant.durationMonth');
  }, [durationUnit, durationDays, locale, t]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/enrollments/pending', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setRows([]);
        return;
      }
      setRows((json.enrollments ?? []) as PendingEnrollment[]);
    } catch {
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const lookupCourse = useCallback(async () => {
    const code = courseCode.trim().toUpperCase();
    if (!code) return;
    setCourseBusy(true);
    setCourse(null);
    try {
      const res = await fetch(`/api/admin/enrollments/grant?course_code=${encodeURIComponent(code)}`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = await res.json();
      if (res.ok && json.success) setCourse(json.course as GrantCourse);
    } catch {
      setCourse(null);
    } finally {
      setCourseBusy(false);
    }
  }, [courseCode]);

  /** Resolves every pasted code in one pass so the administrator sees the class before granting. */
  const resolveStudents = useCallback(async () => {
    const list = parseStudentCodes(codesText);
    if (list.length === 0) return;
    setResolving(true);
    try {
      const results = await Promise.all(
        list.map(async (code): Promise<ResolvedStudent> => {
          try {
            const course = courseCode.trim().toUpperCase();
            const courseParam = course ? `&course_code=${encodeURIComponent(course)}` : '';
            const res = await fetch(`/api/admin/enrollments/grant?student_code=${encodeURIComponent(code)}${courseParam}`, {
              headers: await getCachedAuthHeaders(),
            });
            const json = await res.json();
            if (res.ok && json.success) {
              const seat = json.enrollment as { status?: string | null; method?: string | null } | null;
              const blocked = seat && seat.status === 'approved'
                ? (seat.method === 'admin_grant' ? 'already' as const : 'ineligible' as const)
                : null;
              return { code, status: blocked ?? 'found', name: json.student?.name ?? null };
            }
            return { code, status: 'not_found', name: null };
          } catch {
            return { code, status: 'not_found', name: null };
          }
        }),
      );
      setResolved(results);
    } finally {
      setResolving(false);
    }
  }, [codesText, courseCode]);

  const submitGrant = useCallback(async () => {
    if (!course || foundStudents.length === 0) return;
    setGranting(true);
    try {
      const res = await fetch('/api/admin/enrollments/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({
          studentCodes: foundStudents.map((s) => s.code),
          courseCode: courseCode.trim().toUpperCase(),
          duration,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setGrantResult({
          expiresAt: '',
          outcomes: [{ student_code: '—', status: 'failed', student_name: null, error: json.error || t('pendingEnrollments.grant.failed') }],
        });
        return;
      }
      // The codes stay in the box while the result dialog is open: the
      // administrator reads each outcome first. closeGrantResult() trims the
      // granted codes only when that dialog closes.
      setGrantResult({ expiresAt: json.grant_expires_at ?? expiresPreview, outcomes: (json.results ?? []) as GrantOutcome[] });
    } catch {
      setGrantResult({
        expiresAt: '',
        outcomes: [{ student_code: '—', status: 'failed', student_name: null, error: t('pendingEnrollments.grant.failed') }],
      });
    } finally {
      setGranting(false);
      setConfirmOpen(false);
    }
  }, [course, foundStudents, courseCode, duration, expiresPreview, t]);

  /**
   * Closing the result dialog is the first moment the administrator has read
   * every outcome. Only then do the granted codes leave the box; anything that
   * failed, was already granted or was not found stays so it can be fixed and
   * retried. A grant that granted nothing leaves the form untouched.
   */
  const closeGrantResult = useCallback(() => {
    const outcomes = grantResult?.outcomes ?? [];
    const granted = new Set(
      outcomes.filter((o) => o.status === 'granted').map((o) => o.student_code.trim().toUpperCase())
    );
    if (granted.size > 0) {
      const remaining = parseStudentCodes(codesText).filter((code) => !granted.has(code));
      setCodesText(remaining.join('\n'));
      setResolved((prev) => prev.filter((r) => !granted.has(r.code.trim().toUpperCase())));
      if (remaining.length === 0) {
        setCourse(null);
        setCourseCode('');
      }
    }
    setGrantResult(null);
  }, [grantResult, codesText]);

  const review = useCallback(async () => {
    if (!reviewTarget) return;
    const { row, action } = reviewTarget;
    setReviewBusy(true);
    setBusyId(row.id);
    try {
      const res = await fetch(`/api/admin/enrollments/${row.id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ action }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        setReviewDone({ ok: false, message: json.error || t('pendingEnrollments.actionFailed') });
        return;
      }
      setReviewDone({
        ok: true,
        message: action === 'approve' ? t('pendingEnrollments.approved') : t('pendingEnrollments.rejected'),
      });
      setRows((current) => current.filter((r) => r.id !== row.id));
    } catch {
      setReviewDone({ ok: false, message: t('pendingEnrollments.actionFailed') });
    } finally {
      setReviewBusy(false);
      setBusyId(null);
      setReviewTarget(null);
    }
  }, [reviewTarget, t]);

  const statusLabel = (outcome: GrantOutcome) =>
    outcome.status === 'granted'
      ? t('pendingEnrollments.grant.resultGranted')
      : outcome.status === 'already'
        ? t('pendingEnrollments.grant.resultAlready')
        : outcome.status === 'ineligible'
          ? t('pendingEnrollments.grant.resultIneligible')
          : outcome.status === 'not_found'
            ? t('pendingEnrollments.grant.resultNotFound')
          : t('pendingEnrollments.grant.resultFailed');

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-2">
        <ClipboardList className="mt-0.5 h-5 w-5 shrink-0 text-sky-700 dark:text-foreground" />
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-foreground">{GRANTS_SECTION_TITLE}</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{t('pendingEnrollments.subtitle')}</p>
        </div>
      </div>

      <Tabs defaultValue="grant">
        <TabsList className="h-auto w-full flex-wrap justify-start gap-1 rounded-xl border bg-card p-1">
          <TabsTrigger value="grant" className="gap-1.5 text-xs font-bold sm:text-sm">
            <Gift className="h-4 w-4" />
            {t('pendingEnrollments.grant.title')}
          </TabsTrigger>
          <TabsTrigger value="pending" className="gap-1.5 text-xs font-bold sm:text-sm">
            {t('pendingEnrollments.pendingTitle')}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-muted-foreground">
              {loading ? '…' : rows.length}
            </span>
          </TabsTrigger>
          <TabsTrigger value="activation" className="gap-1.5 text-xs font-bold sm:text-sm">
            {t('pendingEnrollments.activationTitle')}
            <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-bold tabular-nums text-muted-foreground">
              {activationCount ?? '…'}
            </span>
          </TabsTrigger>
          {coinsEnabled && (
            <TabsTrigger value="coins" className="gap-1.5 text-xs font-bold sm:text-sm">
              <Coins className="h-4 w-4" />
              {t('nav.coins')}
            </TabsTrigger>
          )}
        </TabsList>

        {/* ─── 1) منح مقرر لطالب أو أكثر ─── */}
        <TabsContent value="grant" className="mt-0">
        <section className="rounded-xl border bg-card">
        <div className="space-y-4 p-4">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              {t('pendingEnrollments.grant.courseCode')}
            </label>
            <div className="flex gap-2">
              <input
                value={courseCode}
                onChange={(e) => { setCourseCode(e.target.value); setCourse(null); }}
                placeholder={t('pendingEnrollments.grant.courseCodePlaceholder')}
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => void lookupCourse()}
                disabled={courseBusy || !courseCode.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-3 py-2 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {courseBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                {t('pendingEnrollments.grant.verify')}
              </button>
            </div>
            {course && (
              <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
                {course.name} · {course.price.toFixed(2)} {course.currency}
                {course.teacher_name ? ` · ${course.teacher_name}` : ''}
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">
              {t('pendingEnrollments.grant.studentCodes')}
            </label>
            <textarea
              value={codesText}
              onChange={(e) => { setCodesText(e.target.value); setResolved([]); }}
              placeholder={t('pendingEnrollments.grant.studentCodesPlaceholder')}
              rows={3}
              className="w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void resolveStudents()}
                disabled={resolving || codes.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {resolving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Users className="h-3.5 w-3.5" />}
                {t('pendingEnrollments.grant.verifyStudents', { count: String(codes.length) })}
              </button>
              {resolved.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {t('pendingEnrollments.grant.resolvedSummary', {
                    found: String(foundStudents.length),
                    missing: String(missingStudents.length),
                    blocked: String(blockedStudents.length),
                  })}
                </span>
              )}
            </div>

            {resolved.length > 0 && (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {resolved.map((s) => (
                  <li
                    key={s.code}
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                      s.status === 'found'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                        : s.status === 'not_found'
                          ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300'
                          : 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
                    }`}
                  >
                    {s.status === 'found' ? <Check className="h-3 w-3" /> : s.status === 'not_found' ? <X className="h-3 w-3" /> : <AlertTriangle className="h-3 w-3" />}
                    <span dir="ltr">{s.code}</span>
                    {s.name ? <span className="opacity-80">· {s.name}</span> : null}
                    {s.status === 'ineligible' ? <span>· {t('pendingEnrollments.grant.chipPaid')}</span> : null}
                    {s.status === 'already' ? <span>· {t('pendingEnrollments.grant.chipGranted')}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap items-end gap-2 border-t pt-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-muted-foreground">
                {t('pendingEnrollments.grant.durationLabel')}
              </label>
              <div className="flex items-center gap-2">
                <select
                  value={durationUnit}
                  onChange={(e) => setDurationUnit(e.target.value as GrantDurationUnit)}
                  className="rounded-lg border bg-background px-3 py-2 text-sm"
                >
                  <option value="month">{t('pendingEnrollments.grant.durationMonth')}</option>
                  <option value="year">{t('pendingEnrollments.grant.durationYear')}</option>
                  <option value="days">{t('pendingEnrollments.grant.durationCustom')}</option>
                </select>
                {durationUnit === 'days' && (
                  <input
                    type="text"
                    inputMode="numeric"
                    value={arabicDigits(durationDays)}
                    onChange={(e) => setDurationDays(normalizeDigits(e.target.value).replace(/[^0-9]/g, '').slice(0, 4))}
                    className="w-24 rounded-lg border bg-background px-3 py-2 text-sm"
                    aria-label={t('pendingEnrollments.grant.durationDaysLabel')}
                  />
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
            <div className="space-y-1">
              <p className="text-[11px] text-muted-foreground">
                {t('pendingEnrollments.grant.expiryNote', { date: formatGrantDate(expiresPreview), period: periodLabel })}
              </p>
              {foundStudents.length === 0 && blockedStudents.length > 0 && (
                <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                  {t('pendingEnrollments.grant.noEligible')}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setConfirmOpen(true)}
              disabled={!course || foundStudents.length === 0 || granting}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
              {t('pendingEnrollments.grant.confirm')}
            </button>
          </div>
        </div>
      </section>
        </TabsContent>

        {/* ─── 2) طلبات المعلمين بانتظار الموافقة ─── */}
        <TabsContent value="pending" className="mt-0">
        <section className="rounded-xl border bg-card">
        {loading ? (
          <div className="flex items-center justify-center py-10">
            <Loader2 className="h-5 w-5 animate-spin text-sky-700" />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t('pendingEnrollments.empty')}</p>
        ) : (
          <ul className="divide-y">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <p className="truncate text-sm font-bold text-foreground">{row.student_name || '—'}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {row.subject_name || '—'}
                    {row.teacher_name ? ` · ${t('pendingEnrollments.teacher')}: ${row.teacher_name}` : ''}
                  </p>
                  {row.requested_at && (
                    <p className="text-xs text-muted-foreground">
                      {t('pendingEnrollments.requestedAt')}: {new Date(row.requested_at).toLocaleDateString('ar-EG')}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReviewTarget({ row, action: 'approve' })}
                    disabled={busyId === row.id}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
                  >
                    {busyId === row.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    {t('pendingEnrollments.approve')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setReviewTarget({ row, action: 'reject' })}
                    disabled={busyId === row.id}
                    className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    <X className="h-3.5 w-3.5" />
                    {t('pendingEnrollments.reject')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
        </TabsContent>

        {/* ─── 3) طلبات التفعيل المدفوعة ─── */}
        {coinsEnabled && (
          <TabsContent value="coins" className="mt-0">
            {/* Coins live beside the grants, not inside them: the packages, the paid top-ups and the
                direct grants sit in their own panel, and nothing here replaces or hides a grant. */}
            <AdminCoinsSection />
          </TabsContent>
        )}

        <TabsContent value="activation" className="mt-0">
        <section className="rounded-xl border bg-card">
        <div className="p-4">
          <AdminManualActivationPanel onCountChange={setActivationCount} />
        </div>
      </section>
        </TabsContent>
      </Tabs>

      {/* Confirm the grant before it lands */}
      <Dialog open={confirmOpen} onOpenChange={(next) => { if (!next && !granting) setConfirmOpen(false); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('pendingEnrollments.grant.confirmTitle')}</DialogTitle>
            <DialogDescription>{t('pendingEnrollments.grant.confirmDesc')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 text-sm">
            <p className="font-semibold text-foreground">{course?.name}</p>
            <p className="text-muted-foreground">
              {t('pendingEnrollments.grant.confirmCount', { count: String(foundStudents.length) })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('pendingEnrollments.grant.expiryNote', { date: formatGrantDate(expiresPreview), period: periodLabel })}
            </p>
            {missingStudents.length > 0 && (
              <p className="flex items-start gap-1 text-xs text-rose-600 dark:text-rose-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t('pendingEnrollments.grant.confirmSkipped', { count: String(missingStudents.length) })}
              </p>
            )}
            {blockedStudents.length > 0 && (
              <p className="flex items-start gap-1 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {t('pendingEnrollments.grant.confirmBlocked', { count: String(blockedStudents.length) })}
              </p>
            )}
          </div>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              disabled={granting}
              className="rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
            >
              {t('pendingEnrollments.grant.cancel')}
            </button>
            <button
              type="button"
              onClick={() => void submitGrant()}
              disabled={granting || foundStudents.length === 0}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              {granting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {t('pendingEnrollments.grant.confirmAction')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* The per-student result, in full */}
      <Dialog open={Boolean(grantResult)} onOpenChange={(next) => { if (!next) closeGrantResult(); }}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('pendingEnrollments.grant.resultTitle')}</DialogTitle>
            <DialogDescription>
              {grantResult?.expiresAt
                ? t('pendingEnrollments.grant.resultExpiry', { date: formatGrantDate(grantResult.expiresAt) })
                : t('pendingEnrollments.grant.resultNoExpiry')}
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 space-y-1.5 overflow-y-auto">
            {(grantResult?.outcomes ?? []).map((outcome, index) => (
              <li key={`${outcome.student_code}-${index}`} className="flex items-start justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs">
                <span className="min-w-0">
                  <span className="font-mono" dir="ltr">{outcome.student_code}</span>
                  {outcome.student_name ? <span className="text-muted-foreground"> · {outcome.student_name}</span> : null}
                  {outcome.error ? <span className="block text-muted-foreground">{outcome.error}</span> : null}
                </span>
                <span
                  className={`shrink-0 font-bold ${
                    outcome.status === 'granted' ? 'text-emerald-600 dark:text-emerald-300' : 'text-rose-600 dark:text-rose-300'
                  }`}
                >
                  {statusLabel(outcome)}
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <button
              type="button"
              onClick={closeGrantResult}
              className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800"
            >
              {t('pendingEnrollments.grant.close')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Confirm an approval / rejection */}
      <Dialog open={Boolean(reviewTarget)} onOpenChange={(next) => { if (!next && !reviewBusy) setReviewTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {reviewTarget?.action === 'approve'
                ? t('pendingEnrollments.confirmApproveTitle')
                : t('pendingEnrollments.confirmRejectTitle')}
            </DialogTitle>
            <DialogDescription>
              {reviewTarget
                ? t('pendingEnrollments.confirmReviewDesc', {
                    student: reviewTarget.row.student_name || '—',
                    course: reviewTarget.row.subject_name || '—',
                  })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setReviewTarget(null)}
              disabled={reviewBusy}
              className="rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
            >
              {t('pendingEnrollments.grant.cancel')}
            </button>
            <button
              type="button"
              onClick={() => void review()}
              disabled={reviewBusy}
              className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
            >
              {reviewBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
              {t('pendingEnrollments.confirmAction')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* The review result */}
      <Dialog open={Boolean(reviewDone)} onOpenChange={(next) => { if (!next) setReviewDone(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {reviewDone?.ok ? t('pendingEnrollments.resultOkTitle') : t('pendingEnrollments.resultFailTitle')}
            </DialogTitle>
            <DialogDescription>{reviewDone?.message ?? ''}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              type="button"
              onClick={() => setReviewDone(null)}
              className="rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800"
            >
              {t('pendingEnrollments.grant.close')}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
