'use client';

/**
 * One-line admin toggle for the student-side teacher list.
 *
 * OFF (default): a student sees only the teachers they are linked to.
 * ON: every published teacher is listed; the page's own filters still apply.
 *
 * Teacher-code and course-code search are unaffected. Admin-only, manual.
 */

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';

export default function TeacherVisibilityCard() {
  const [value, setValue] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/admin/teacher-visibility')
      .then((r) => r.json())
      .then((d) => { if (alive) setValue(Boolean(d?.show_all_published_teachers)); })
      .catch(() => undefined)
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const toggle = async () => {
    const next = !value;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/teacher-visibility', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ show_all_published_teachers: next }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || 'تعذّر حفظ الإعداد');
        return;
      }
      setValue(next);
      toast.success(next ? 'سيظهر كل المعلمين المنشورين للطلاب' : 'سيظهر للطالب المعلمون المرتبطون به فقط');
    } catch {
      toast.error('تعذّر حفظ الإعداد');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 px-1 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> جارٍ تحميل إعداد عرض المعلمين…
      </div>
    );
  }

  return (
    <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border bg-card px-4 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-foreground">عرض كل المعلمين المنشورين للطلاب</p>
        <p className="text-[11px] text-muted-foreground">مغلق افتراضيًا — البحث بالكود يعمل في الحالتين</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        onClick={() => void toggle()}
        disabled={saving}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:opacity-50 ${value ? 'bg-sky-700' : 'bg-muted-foreground/30'}`}
      >
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${value ? 'left-[18px]' : 'left-0.5'}`} />
      </button>
    </div>
  );
}
