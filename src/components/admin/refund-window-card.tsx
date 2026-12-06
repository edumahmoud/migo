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

export default function RefundWindowCard() {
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

  const validNumber = (n: number) => Number.isInteger(n) && n >= MIN_HOURS && n <= MAX_HOURS;
  const valid = validNumber(hold) && validNumber(request);
  const changed = valid && (hold !== savedHold || request !== savedRequest);

  const handleSave = async () => {
    if (!valid) {
      toast.error(t('admin.refundWindowHoursInvalid'));
      return;
    }
    const ok = await confirm({
      title: t('admin.confirmWindowTitle'),
      description: t('admin.confirmWindowDesc'),
      details: [
        { label: t('admin.refundWindowHours'), value: `${savedHold} → ${hold}`, strong: savedHold !== hold },
        { label: t('admin.refundRequestWindowHours'), value: `${savedRequest} → ${request}`, strong: savedRequest !== request },
      ],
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
        body: JSON.stringify({ refund_window_hours: hold, refund_request_window_hours: request }),
      });
      const result = await res.json();
      if (!res.ok || result.error) {
        toast.error(result.error || t('common.unexpectedError'));
        return;
      }
      setSavedHold(hold);
      setSavedRequest(request);
      setEditing(false);
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center justify-between gap-2 text-sm font-semibold">
          <span className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-sky-700 dark:text-foreground" />
            {t('admin.windowSettingsTitle')}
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
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="refund-window-hours" className="text-xs text-muted-foreground">
              {t('admin.refundWindowHours')}
            </Label>
            <Input
              id="refund-window-hours"
              type="number"
              min={MIN_HOURS}
              max={MAX_HOURS}
              step={1}
              dir="ltr"
              value={Number.isFinite(hold) ? hold : ''}
              onChange={(e) => setHold(Number(e.target.value))}
              className="h-10 text-sm"
              disabled={!editing || saving || loading}
            />
            <p className="text-[10px] text-muted-foreground">{t('admin.refundWindowHoursHint')}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="refund-request-window-hours" className="text-xs text-muted-foreground">
              {t('admin.refundRequestWindowHours')}
            </Label>
            <Input
              id="refund-request-window-hours"
              type="number"
              min={MIN_HOURS}
              max={MAX_HOURS}
              step={1}
              dir="ltr"
              value={Number.isFinite(request) ? request : ''}
              onChange={(e) => setRequest(Number(e.target.value))}
              className="h-10 text-sm"
              disabled={!editing || saving || loading}
            />
            <p className="text-[10px] text-muted-foreground">{t('admin.refundRequestWindowHoursHint')}</p>
          </div>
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
