'use client';

/**
 * TeacherRefundFeeCell — the per-teacher «يتحمل رسوم البوابة عند الاسترجاع»
 * switch in the admin teacher table (v235).
 *
 * On: this teacher bears the gateway fee on refunds of their sales, whoever
 * performs the refund. Off (default): the platform bears it in both cases.
 * The switch only writes users.bears_refund_gateway_fee — refunds already
 * created keep their recorded split and existing debits are untouched.
 */

import { useState } from 'react';
import { toast } from 'sonner';
import { Switch } from '@/components/ui/switch';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';

export function TeacherRefundFeeCell({
  teacherId,
  value,
  onSaved,
}: {
  teacherId: string;
  value: boolean | null | undefined;
  onSaved: (v: boolean) => void;
}) {
  const { t } = useTranslations();
  const [on, setOn] = useState(Boolean(value));
  const [saving, setSaving] = useState(false);

  const save = async (next: boolean) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/teachers/${teacherId}/refund-fee-bearing`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ bears_refund_gateway_fee: next }),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(json.error || t('adminTeachers.refundFeeUpdateFailed'));
        return;
      }
      setOn(next);
      onSaved(next);
      toast.success(next ? t('adminTeachers.refundFeeOnToast') : t('adminTeachers.refundFeeOffToast'));
    } catch {
      toast.error(t('adminTeachers.unexpectedError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col items-center gap-1">
      <Switch
        checked={on}
        disabled={saving}
        onCheckedChange={save}
        aria-label={t('adminTeachers.refundFee')}
      />
      <span className={`text-[10px] ${on ? 'text-rose-600 dark:text-rose-400' : 'text-muted-foreground'}`}>
        {on ? t('adminTeachers.refundFeeOn') : t('adminTeachers.refundFeeOff')}
      </span>
    </div>
  );
}
