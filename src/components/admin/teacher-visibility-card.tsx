'use client';

/**
 * The student-side teacher list switch.
 *
 * OFF (default): a student sees only the teachers they are linked to.
 * ON: every published teacher is listed; the page's own filters still apply.
 *
 * Teacher-code and course-code search are unaffected — they answer the same
 * way in both states. Only an admin can flip this, and nothing flips it
 * automatically.
 */

import { useEffect, useState } from 'react';
import { Loader2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function TeacherVisibilityCard() {
  const [value, setValue] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/admin/teacher-visibility')
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        setValue(Boolean(d?.show_all_published_teachers));
      })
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

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Users className="h-4 w-4" />
          عرض المعلمين للطلاب
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> جارٍ التحميل…
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">
                  {value ? 'كل المعلمين المنشورين' : 'المعلمون المرتبطون بالطالب فقط'}
                </p>
                <p className="text-xs text-muted-foreground">
                  البحث بكود المعلم أو كود المقرر يعمل في الحالتين.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={value}
                onClick={() => void toggle()}
                disabled={saving}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-50 ${value ? 'bg-sky-700' : 'bg-muted-foreground/30'}`}
              >
                <span
                  className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${value ? 'left-[22px]' : 'left-0.5'}`}
                />
              </button>
            </div>
            <p className="text-xs text-muted-foreground">
              الافتراضي مغلق. التفعيل يدوي من الأدمن فقط، ولا يتم تلقائيًا.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
