'use client';

/**
 * GatewayFeeQueueCard — the gateway-fee queue, where it can be seen and retried.
 *
 * A payment whose provider fee could not be established is recorded as a job
 * instead of being priced from the configured figure. The daily drain
 * (/api/cron/gateway-fee-drain) prices them; this card shows what is still
 * waiting, why, and lets an admin retry now. Retrying is safe twice: the ledger
 * function refuses a row that already carries a fee and a job is only marked
 * posted while it is still waiting.
 */

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { RefreshCw } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { getCachedAuthHeaders } from '@/lib/client-auth';

interface QueueJob {
  id: string;
  provider_txn_id: string;
  currency: string;
  gross: number;
  fee: number | null;
  state: string;
  reason: string;
  attempts: number;
  max_attempts: number;
  next_attempt_at: string | null;
  created_at: string;
  posted_at: string | null;
  orders: Array<{ order_id: string; paid_minor: number }>;
  retryable: boolean;
}

const money = (n: number, currency: string) => `${n.toFixed(2)} ${currency}`;

export function GatewayFeeQueueCard() {
  const { t, locale } = useTranslations();
  const [jobs, setJobs] = useState<QueueJob[] | null>(null);
  const [counts, setCounts] = useState<{ awaiting: number; retryable: number; posted: number; manual_review: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/gateway-fees/queue', { headers: await getCachedAuthHeaders() });
      const json = await res.json();
      if (!json.success) {
        toast.error(t('adminFinancial.queue.loadFailed'));
        return;
      }
      setJobs(json.jobs as QueueJob[]);
      setCounts(json.counts);
    } catch {
      toast.error(t('adminFinancial.queue.loadFailed'));
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const retry = async (jobIds?: string[]) => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/gateway-fees/queue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify(jobIds ? { job_ids: jobIds } : {}),
      });
      const json = await res.json();
      if (!json.success) {
        toast.error(t('adminFinancial.queue.retryFailed'));
        return;
      }
      toast.success(t('adminFinancial.queue.retried', { posted: json.posted ?? 0, failed: json.failed ?? 0, skipped: json.skipped ?? 0 }));
      await load();
    } catch {
      toast.error(t('adminFinancial.queue.retryFailed'));
    } finally {
      setBusy(false);
    }
  };

  const stateLabel = (job: QueueJob) =>
    job.state === 'posted'
      ? t('adminFinancial.queue.statePosted')
      : job.state === 'manual_review'
        ? t('adminFinancial.queue.stateManual')
        : t('adminFinancial.queue.stateWaiting');

  const reasonLabel = (reason: string) => {
    switch (reason) {
      case 'verified_fee': return t('adminFinancial.queue.reasonVerified');
      case 'provider_unavailable': return t('adminFinancial.queue.reasonUnavailable');
      case 'fee_components_missing': return t('adminFinancial.queue.reasonComponents');
      case 'provider_not_wired': return t('adminFinancial.queue.reasonNotWired');
      case 'allocation_mismatch': return t('adminFinancial.queue.reasonAllocation');
      case 'not_checked': return t('adminFinancial.queue.reasonNotChecked');
      default: return reason;
    }
  };

  const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString(locale === 'en' ? 'en-GB' : 'ar-EG', { dateStyle: 'short', timeStyle: 'short' }) : '—';

  // Nothing waiting and nothing to explain: stay out of the way entirely.
  if (counts && counts.total === 0) return null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <CardTitle className="text-base">{t('adminFinancial.queue.title')}</CardTitle>
          <div className="flex items-center gap-2">
            {counts && (
              <span className="text-xs text-muted-foreground">
                {t('adminFinancial.queue.summary', { awaiting: counts.awaiting, retryable: counts.retryable, posted: counts.posted })}
              </span>
            )}
            <Button size="sm" variant="outline" className="h-8" onClick={() => void retry()} disabled={busy || !counts || counts.retryable === 0}>
              <RefreshCw className={`h-3.5 w-3.5 me-1 ${busy ? 'animate-spin' : ''}`} />
              {t('adminFinancial.queue.retryAll')}
            </Button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground mt-1">{t('adminFinancial.queue.subtitle')}</p>
      </CardHeader>
      <CardContent>
        {jobs === null ? (
          <p className="text-xs text-muted-foreground">{t('adminFinancial.queue.loading')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-muted-foreground">
                  <th className="p-2 text-start font-medium">{t('adminFinancial.queue.txn')}</th>
                  <th className="p-2 text-start font-medium">{t('adminFinancial.queue.state')}</th>
                  <th className="p-2 text-start font-medium">{t('adminFinancial.queue.reason')}</th>
                  <th className="p-2 text-end font-medium">{t('adminFinancial.queue.gross')}</th>
                  <th className="p-2 text-end font-medium">{t('adminFinancial.queue.fee')}</th>
                  <th className="p-2 text-end font-medium">{t('adminFinancial.queue.attempts')}</th>
                  <th className="p-2 text-start font-medium">{t('adminFinancial.queue.nextAttempt')}</th>
                  <th className="p-2 text-center font-medium">{t('adminFinancial.queue.action')}</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id} className="border-t">
                    <td className="p-2 font-mono" dir="ltr">{job.provider_txn_id}</td>
                    <td className="p-2">{stateLabel(job)}</td>
                    <td className="p-2">{reasonLabel(job.reason)}</td>
                    <td className="p-2 text-end font-mono">{money(job.gross, job.currency)}</td>
                    <td className="p-2 text-end font-mono">{job.fee === null ? '—' : money(job.fee, job.currency)}</td>
                    <td className="p-2 text-end font-mono">{job.attempts}/{job.max_attempts}</td>
                    <td className="p-2">{job.state === 'posted' ? date(job.posted_at) : date(job.next_attempt_at)}</td>
                    <td className="p-2 text-center">
                      {job.retryable ? (
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-[11px]" onClick={() => void retry([job.id])} disabled={busy}>
                          {t('adminFinancial.queue.retryOne')}
                        </Button>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
