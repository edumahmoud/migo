'use client';

import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

/** Inline editor for the per-teacher fixed amount deducted on every subscription payment. */
export function TeacherFixedFeeCell({
  teacherId,
  teacherName,
  value,
  onSaved,
}: {
  teacherId: string;
  teacherName: string;
  value: number | null | undefined;
  onSaved: (v: number | null) => void;
}) {
  const { t } = useTranslations();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const text = (draft ?? '').trim();
    let next: number | null = null;
    if (text !== '') {
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0 || n > 100000) {
        toast.error(t('adminTeachers.fixedFeeInvalid'));
        return;
      }
      next = Math.round(n * 100) / 100;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/fixed-fee`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ commission_fixed_amount: next }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('adminTeachers.commissionUpdateFailed'));
        return;
      }
      onSaved(json.commission_fixed_amount);
      setDraft(null);
      toast.success(t('adminTeachers.fixedFeeUpdated'));
    } catch {
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setSaving(false);
    }
  };

  if (draft === null) {
    return (
      <button
        type="button"
        onClick={() => setDraft(value === null || value === undefined ? '' : String(value))}
        className="inline-flex items-center gap-1 rounded-md border border-transparent hover:border-violet-300 hover:bg-violet-50 dark:hover:bg-violet-900/10 px-2 py-1 text-xs font-mono font-medium text-violet-700 dark:text-violet-300 transition-colors dark:hover:border-violet-500/30"
        title={t('adminTeachers.fixedFeeEdit')}
      >
        {value === null || value === undefined
          ? <span className="text-muted-foreground">{t('adminTeachers.generalShort')}</span>
          : Number(value).toFixed(2)}
      </button>
    );
  }

  return (
    <div className="flex flex-col items-center gap-1 min-w-[110px]">
      <Input
        type="number"
        inputMode="decimal"
        step="0.01"
        min="0"
        aria-label={t('adminTeachers.fixedFeeAria', { name: teacherName })}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') { e.preventDefault(); void save(); }
          else if (e.key === 'Escape') { e.preventDefault(); setDraft(null); }
        }}
        placeholder={t('adminTeachers.generalShort')}
        disabled={saving}
        className="h-7 w-20 text-center text-xs"
      />
      <div className="flex items-center gap-1">
        <Button size="sm" className="h-6 px-2 text-[10px]" onClick={() => void save()} disabled={saving} title={t('adminTeachers.saveLabel')}>
          {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : t('adminTeachers.saveLabel')}
        </Button>
        <Button size="sm" variant="ghost" className="h-6 px-2 text-[10px]" onClick={() => setDraft(null)} disabled={saving} title={t('adminTeachers.cancelTitle')}>
          {t('adminTeachers.cancelLabel')}
        </Button>
      </div>
      <p className="text-[9px] text-muted-foreground text-center max-w-[150px]">{t('adminTeachers.fixedFeeHint')}</p>
    </div>
  );
}
