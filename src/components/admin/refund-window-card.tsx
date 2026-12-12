'use client';

/**
 * Two platform-wide windows, both stored on the single institution_settings
 * row (never per teacher):
 *   - refund_window_hours: how long a teacher's share stays pending before it
 *     can be settled (the settlement hold).
 *   - refund_request_window_hours: how long after activation a student may ask
 *     for a refund.
 *
 * Both fields are locked by default; editing needs an explicit unlock and the
 * save asks for confirmation with the old and the new value.
 */

import { useEffect, useState } from 'react';
import { Clock, Loader2, Lock, Pencil, Save, ShieldCheck } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from 'sonner';

const MIN_HOURS = 1;
const MAX_HOURS = 720;

type WindowMode = 'hold' | 'request';

export default function RefundWindowCard({ mode = 'hold' }: { mode?: WindowMode }) {
  const { t } = useTranslations();
  const { confirm, confirmDialog } = useConfirmDialog();
  const [hold, setHold] = useState<number>(48);
  const [request, setRequest] = useState<number>(48);
  const [savedHold, setSavedHold] = useState<number>(48);
  const [savedRequest, setSavedRequest] = useState<number>(48);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/finance/refund-window')
      .then((r) => r.json())
      .then((d) => {
        const h = Number(d?.refund_window_hours);
        const rq = Number(d?.refund_request_window_hours);
        if (!alive) return;
        if (Number.isFinite(h) && h >= MIN_HOURS) { setHold(h); setSavedHold(h); }
        if (Number.isFinite(rq) && rq >= MIN_HOURS) { setRequest(rq); setSavedRequest(rq); }
      })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const isHold = mode === 'hold';
  const value = isHold ? hold : request;
  const savedValue = isHold ? savedHold : savedRequest;
  const setValue = isHold ? setHold : setRequest;
  const label = isHold ? t('admin.refundWindowHours') : t('admin.refundRequestWindowHours');
  const hint = isHold ? t('admin.refundWindowHoursHint') : t('admin.refundRequestWindowHoursHint');
  const inputId = isHold ? 'refund-window-hours' : 'refund-request-window-hours';

  const validNumber = (n: number) => Number.isInteger(n) && n >= MIN_HOURS && n <= MAX_HOURS;
  const valid = validNumber(value);
  const changed = valid && value !== savedValue;

  const handleSave = async () => {
    if (!valid) {
      toast.error(t('admin.refundWindowHoursInvalid'));
      return;
    }
    const ok = await confirm({
      title: t('admin.confirmWindowTitle'),
      description: t('admin.confirmWindowDesc'),
      details: [{ label, value: `${savedValue} → ${value}`, strong: true }],
      confirmLabel: t('common.save'),
      cancelLabel: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;

    setSaving(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/finance/refund-window', {
        method: 'PUT',
        headers,
        body: JSON.stringify(isHold ? { refund_window_hours: value } : { refund_request_window_hours: value }),
      });
      const result = await res.json();
      if (!res.ok || result.error) {
        toast.error(result.error || t('common.unexpectedError'));
        return;
      }
      if (isHold) setSavedHold(value); else setSavedRequest(value);
      setEditing(false);
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4 pb-0">
        <CardTitle className="flex items-center justify-between gap-2 text-sm font-semibold">
          <span className="flex items-center gap-2 whitespace-nowrap">
            <Clock className="h-4 w-4 text-sky-700 dark:text-foreground" />
            {label}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => setEditing((v) => !v)}
            disabled={saving || loading}
          >
            {editing ? <Lock className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
            {editing ? t('admin.lockSettings') : t('admin.editSettings')}
          </Button>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 px-4">
        <div className="space-y-1.5 max-w-[12rem]">
          <Input
            id={inputId}
            type="number"
            min={MIN_HOURS}
            max={MAX_HOURS}
            step={1}
            dir="ltr"
            value={Number.isFinite(value) ? value : ''}
            onChange={(e) => setValue(Number(e.target.value))}
            className="h-9 text-sm"
            disabled={!editing || saving || loading}
          />
          <p className="text-[10px] text-muted-foreground">{hint}</p>
        </div>
        {editing && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="h-9 bg-sky-600 text-white hover:bg-sky-700 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
              onClick={handleSave}
              disabled={saving || loading || !changed}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4 me-1.5" />}
              {t('common.save')}
            </Button>
            <span className="text-[11px] text-muted-foreground inline-flex items-center gap-1">
              <ShieldCheck className="h-3.5 w-3.5" />
              {t('admin.windowSettingsLockedHint')}
            </span>
          </div>
        )}
      </CardContent>
      {confirmDialog}
    </Card>
  );
}
