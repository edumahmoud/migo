'use client';

/**
 * Platform refund window (hours) — the settlement hold.
 *
 * One global number for the whole platform (institution_settings, not a
 * per-teacher setting): a teacher's share of a sale stays pending until this
 * many hours have passed since activation, and the student's refund window is
 * the same number. Lives in the المدفوعات (settlements) tab of the admin
 * financial section.
 */

import { useEffect, useState } from 'react';
import { Clock, Loader2, Save } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from 'sonner';

const MIN_HOURS = 1;
const MAX_HOURS = 720;

export default function RefundWindowCard() {
  const { t } = useTranslations();
  const [hours, setHours] = useState<number>(48);
  const [saved, setSaved] = useState<number>(48);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/finance/refund-window')
      .then((r) => r.json())
      .then((d) => {
        const h = Number(d?.refund_window_hours);
        if (alive && Number.isFinite(h) && h >= MIN_HOURS) {
          setHours(h);
          setSaved(h);
        }
      })
      .catch(() => {})
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const valid = Number.isInteger(hours) && hours >= MIN_HOURS && hours <= MAX_HOURS;
  const changed = valid && hours !== saved;

  const handleSave = async () => {
    if (!valid) {
      toast.error(t('admin.refundWindowHoursInvalid'));
      return;
    }
    setSaving(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/finance/refund-window', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ hours }),
      });
      const result = await res.json();
      if (!res.ok || result.error) {
        toast.error(result.error || t('common.unexpectedError'));
        return;
      }
      setSaved(hours);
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
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <Clock className="h-4 w-4 text-sky-700 dark:text-foreground" />
          {t('admin.refundWindowHours')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-end gap-2">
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
              value={Number.isFinite(hours) ? hours : ''}
              onChange={(e) => setHours(Number(e.target.value))}
              className="h-10 w-28 text-sm"
              disabled={saving || loading}
            />
          </div>
          <Button
            type="button"
            size="sm"
            className="h-10 bg-sky-600 text-white hover:bg-sky-700 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            onClick={handleSave}
            disabled={saving || loading || !changed}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4 me-1.5" />}
            {t('common.save')}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed">{t('admin.refundWindowHoursHint')}</p>
      </CardContent>
    </Card>
  );
}
