'use client';

/**
 * The settlement transfer fee settings.
 *
 * The fee is a percentage of the payout amount; the VAT is a percentage of the
 * fee, not of the payout. Nothing is charged until a rate is set — a made-up
 * default would put a wrong number in every settlement.
 *
 * This is NOT the payment gateway fee on the student's payment: that one is
 * financial_ledger.gateway_fee and is taken at payment time.
 */
import { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Loader2, Percent, Save } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { toast } from 'sonner';

export default function TransferFeeSettingsCard() {
  const { t } = useTranslations();
  const [fee, setFee] = useState<string>('0');
  const [vat, setVat] = useState<string>('14');
  const [savedFee, setSavedFee] = useState<string>('0');
  const [savedVat, setSavedVat] = useState<string>('14');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch('/api/finance/transfer-fee', { headers: await getCachedAuthHeaders() });
        const d = await res.json();
        if (!alive || !d?.success) return;
        const f = String(Number(d.fee_percent ?? 0));
        const v = String(Number(d.vat_percent ?? 0));
        setFee(f); setSavedFee(f); setVat(v); setSavedVat(v);
      } catch { /* keep the defaults on screen */ } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  const changed = fee !== savedFee || vat !== savedVat;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/finance/transfer-fee', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ fee_percent: Number(fee), vat_percent: Number(vat) }),
      });
      const d = await res.json();
      if (!d?.success) throw new Error(d?.error || 'save_failed');
      const f = String(Number(d.fee_percent)); const v = String(Number(d.vat_percent));
      setFee(f); setSavedFee(f); setVat(v); setSavedVat(v);
      toast.success(t('common.success'));
    } catch {
      toast.error(t('common.unexpectedError'));
    } finally { setSaving(false); }
  };

  // Worked example on 100 EGP so the two rates are unmistakable.
  const exampleFee = Math.round((Number(fee) || 0) * 100) / 100;
  const exampleVat = Math.round(exampleFee * ((Number(vat) || 0) / 100) * 100) / 100;

  return (
    <Card className="gap-3 py-4">
      <CardHeader className="px-4 pb-0">
        <CardTitle className="flex items-center gap-2 whitespace-nowrap text-sm font-semibold">
          <Percent className="h-4 w-4 shrink-0 text-sky-700 dark:text-foreground" />
          {t('adminTeachers.transferFeeSettingsTitle')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 px-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-[8rem]">
            <span className="text-[10px] font-medium text-muted-foreground">{t('adminTeachers.transferFeePercent')}</span>
            <Input type="number" min={0} max={100} step="0.01" dir="ltr" value={fee}
              onChange={(e) => setFee(e.target.value)} className="mt-1 h-9 text-sm" disabled={loading || saving} />
          </label>
          <label className="flex-1 min-w-[8rem]">
            <span className="text-[10px] font-medium text-muted-foreground">{t('adminTeachers.transferVatPercent')}</span>
            <Input type="number" min={0} max={100} step="0.01" dir="ltr" value={vat}
              onChange={(e) => setVat(e.target.value)} className="mt-1 h-9 text-sm" disabled={loading || saving} />
          </label>
          <Button
            type="button"
            size="sm"
            className="h-9 shrink-0 gap-1.5 bg-sky-600 text-white hover:bg-sky-700 dark:bg-white/10 dark:border dark:border-border dark:text-foreground"
            onClick={save}
            disabled={!changed || loading || saving}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {t('common.save')}
          </Button>
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">{t('adminTeachers.transferFeeSettingsHint')}</p>
        <p className="text-[10px] leading-4 text-muted-foreground" dir="ltr">
          100 → {exampleFee.toFixed(2)} + {exampleVat.toFixed(2)} = {(exampleFee + exampleVat).toFixed(2)}
        </p>
      </CardContent>
    </Card>
  );
}
