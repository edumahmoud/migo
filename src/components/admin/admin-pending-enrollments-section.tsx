'use client';

/**
 * Admin screen «منح الطلاب».
 *
 * Two things live here:
 *   1. the queue of enrolments a teacher added by hand to a PAID course — no
 *      order, no payment, so they land as `pending` until approved here
 *      (/api/admin/enrollments/[id]/review);
 *   2. a manual grant: the admin looks the student up by their student code,
 *      the course up by its join code, and hands the course over with no
 *      payment (/api/admin/enrollments/grant, method `admin_grant`).
 */

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Check, X, ClipboardList, Gift, Search } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';
import AdminManualActivationPanel from '@/components/admin/admin-manual-activation-panel';
import { GRANTS_SECTION_TITLE } from '@/lib/admin/sections';

interface PendingEnrollment {
  id: string;
  student_id: string;
  student_name: string;
  subject_id: string;
  subject_name: string;
  teacher_name: string;
  requested_at: string | null;
}

export default function AdminPendingEnrollmentsSection() {
  const { t } = useTranslations();
  const [rows, setRows] = useState<PendingEnrollment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [grantStudentCode, setGrantStudentCode] = useState('');
  const [grantCourseCode, setGrantCourseCode] = useState('');
  const [grantStudent, setGrantStudent] = useState<{ id: string; name: string | null; email: string | null; student_code: string | null } | null>(null);
  const [grantCourse, setGrantCourse] = useState<{ id: string; name: string; price: number; currency: string; teacher_name: string | null } | null>(null);
  const [grantBusy, setGrantBusy] = useState<'student' | 'course' | 'save' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/enrollments/pending', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('pendingEnrollments.loadFailed'));
        return;
      }
      setRows((json.enrollments ?? []) as PendingEnrollment[]);
    } catch {
      toast.error(t('pendingEnrollments.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const review = useCallback(
    async (row: PendingEnrollment, action: 'approve' | 'reject') => {
      setBusyId(row.id);
      try {
        const res = await fetch(`/api/admin/enrollments/${row.id}/review`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
          body: JSON.stringify({ action }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          toast.error(json.error || t('pendingEnrollments.actionFailed'));
          return;
        }
        toast.success(action === 'approve' ? t('pendingEnrollments.approved') : t('pendingEnrollments.rejected'));
        setRows((current) => current.filter((r) => r.id !== row.id));
      } catch {
        toast.error(t('pendingEnrollments.actionFailed'));
      } finally {
        setBusyId(null);
      }
    },
    [t],
  );

  const lookupStudent = useCallback(async () => {
    const code = grantStudentCode.trim().toUpperCase();
    if (!code) return;
    setGrantBusy('student');
    setGrantStudent(null);
    try {
      const res = await fetch(`/api/admin/enrollments/grant?student_code=${encodeURIComponent(code)}`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('pendingEnrollments.grant.studentNotFound'));
        return;
      }
      setGrantStudent(json.student);
    } catch {
      toast.error(t('pendingEnrollments.grant.studentNotFound'));
    } finally {
      setGrantBusy(null);
    }
  }, [grantStudentCode, t]);

  const lookupCourse = useCallback(async () => {
    const code = grantCourseCode.trim().toUpperCase();
    if (!code) return;
    setGrantBusy('course');
    setGrantCourse(null);
    try {
      const res = await fetch(`/api/admin/enrollments/grant?course_code=${encodeURIComponent(code)}`, {
        headers: await getCachedAuthHeaders(),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('pendingEnrollments.grant.courseNotFound'));
        return;
      }
      setGrantCourse(json.course);
    } catch {
      toast.error(t('pendingEnrollments.grant.courseNotFound'));
    } finally {
      setGrantBusy(null);
    }
  }, [grantCourseCode, t]);

  const submitGrant = useCallback(async () => {
    if (!grantStudent || !grantCourse) return;
    setGrantBusy('save');
    try {
      const res = await fetch('/api/admin/enrollments/grant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ studentCode: grantStudent.student_code, courseCode: grantCourseCode.trim().toUpperCase() }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('pendingEnrollments.grant.failed'));
        return;
      }
      toast.success(t('pendingEnrollments.grant.done'));
      setGrantStudent(null);
      setGrantCourse(null);
      setGrantStudentCode('');
      setGrantCourseCode('');
    } catch {
      toast.error(t('pendingEnrollments.grant.failed'));
    } finally {
      setGrantBusy(null);
    }
  }, [grantStudent, grantCourse, grantCourseCode, t]);

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <ClipboardList className="h-5 w-5 text-sky-700 dark:text-foreground" />
        <h2 className="text-lg font-bold text-foreground">{GRANTS_SECTION_TITLE}</h2>
      </div>
      <p className="text-sm text-muted-foreground">{t('pendingEnrollments.subtitle')}</p>

      {/* منح يدوي: كود الطالب ثم كود المقرر ثم التأكيد */}
      <div className="rounded-xl border bg-card p-4">
        <div className="mb-3 flex items-center gap-2">
          <Gift className="h-4 w-4 text-sky-700 dark:text-foreground" />
          <h3 className="text-sm font-bold text-foreground">{t('pendingEnrollments.grant.title')}</h3>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">{t('pendingEnrollments.grant.studentCode')}</label>
            <div className="flex gap-2">
              <input
                value={grantStudentCode}
                onChange={(e) => { setGrantStudentCode(e.target.value); setGrantStudent(null); }}
                placeholder={t('pendingEnrollments.grant.studentCodePlaceholder')}
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => void lookupStudent()}
                disabled={grantBusy === 'student' || !grantStudentCode.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-3 py-2 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {grantBusy === 'student' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                {t('pendingEnrollments.grant.verify')}
              </button>
            </div>
            {grantStudent && (
              <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
                {grantStudent.name || grantStudent.email} · {grantStudent.student_code}
              </p>
            )}
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-muted-foreground">{t('pendingEnrollments.grant.courseCode')}</label>
            <div className="flex gap-2">
              <input
                value={grantCourseCode}
                onChange={(e) => { setGrantCourseCode(e.target.value); setGrantCourse(null); }}
                placeholder={t('pendingEnrollments.grant.courseCodePlaceholder')}
                disabled={!grantStudent}
                className="w-full rounded-lg border bg-background px-3 py-2 text-sm disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => void lookupCourse()}
                disabled={!grantStudent || grantBusy === 'course' || !grantCourseCode.trim()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border px-3 py-2 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
              >
                {grantBusy === 'course' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                {t('pendingEnrollments.grant.verify')}
              </button>
            </div>
            {grantCourse && (
              <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-400">
                {grantCourse.name} · {grantCourse.price.toFixed(2)} {grantCourse.currency}
                {grantCourse.teacher_name ? ` · ${grantCourse.teacher_name}` : ''}
              </p>
            )}
          </div>
        </div>

        <div className="mt-3 flex items-center justify-end">
          <button
            type="button"
            onClick={() => void submitGrant()}
            disabled={!grantStudent || !grantCourse || grantBusy === 'save'}
            className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-4 py-2 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
          >
            {grantBusy === 'save' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
            {t('pendingEnrollments.grant.confirm')}
          </button>
        </div>
      </div>

      <AdminManualActivationPanel />

      {loading ? (
        <div className="flex items-center justify-center rounded-xl border bg-card py-10">
          <Loader2 className="h-5 w-5 animate-spin text-sky-700" />
        </div>
      ) : rows.length === 0 ? (
        <div className="rounded-xl border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
          {t('pendingEnrollments.empty')}
        </div>
      ) : (
        <div className="divide-y rounded-xl border bg-card">
          {rows.map((row) => (
            <div key={row.id} className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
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
                  onClick={() => void review(row, 'approve')}
                  disabled={busyId === row.id}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-sky-800 disabled:opacity-50"
                >
                  {busyId === row.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                  {t('pendingEnrollments.approve')}
                </button>
                <button
                  type="button"
                  onClick={() => void review(row, 'reject')}
                  disabled={busyId === row.id}
                  className="inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <X className="h-3.5 w-3.5" />
                  {t('pendingEnrollments.reject')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
