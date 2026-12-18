'use client';

/**
 * StoragePlansView — v134q
 *
 * The storage plans modal (opens from the status card header button).
 *
 * v134q changes:
 *   - Plans are SUBSCRIPTIONS: monthly or yearly (duration toggle).
 *   - Compact cards (no oversized size display, no fake "most popular"
 *     ribbon, no bottom info note).
 *   - Plans smaller than the current active upgrade are restricted.
 *   - The status card shows the subscription expiry countdown.
 */

import { useState, useEffect } from 'react';
import {
  HardDrive, Loader2, CheckCircle2, Clock, AlertCircle,
  Sparkles, ChevronDown, ChevronUp, Plus, Zap, CalendarClock,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogScrollArea,
} from '@/components/ui/dialog';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';
import MascotLoader from '@/components/shared/mascot-loader';

interface StoragePlan {
  id: string;
  name: string;
  name_en: string | null;
  size_mb: number;
  price: number;
  price_monthly: number | null; // v134q: subscription prices
  price_yearly: number | null;  // v134q: NULL = yearly not offered
  currency: string;
  sort_order: number;
}

interface StorageStatus {
  free_quota: number;
  upgrade_size: number;
  total_quota: number;
  used_mb: number;
  remaining_mb: number;
  pct: number;
  is_full: boolean;
  active_upgrade: {
    id: string;
    plan_id: string;
    size_mb: number;
    price: number;
    duration_type?: 'permanent' | 'monthly' | 'yearly' | null; // v134q
    expires_at?: string | null;                                  // v134q
  } | null;
  plans: StoragePlan[];
}

function formatSize(mb: number, t: (key: string) => string): string {
  if (mb >= 1048576) return `${(mb / 1048576).toFixed(0)} ${t('storagePlans.unitTb')}`;
  if (mb >= 1024) return `${(mb / 1024).toFixed(0)} ${t('storagePlans.unitGb')}`;
  return `${mb} ${t('storagePlans.unitMb')}`;
}

/** Compact size display: returns { value, unit } for big visual display. */
function splitSize(mb: number, t: (key: string) => string): { value: string; unit: string } {
  if (mb >= 1048576) return { value: (mb / 1048576).toFixed(0), unit: t('storagePlans.unitTb') };
  if (mb >= 1024) return { value: (mb / 1024).toFixed(0), unit: t('storagePlans.unitGb') };
  return { value: String(mb), unit: t('storagePlans.unitMb') };
}

/** Days left until an ISO expiry date (null when permanent/no expiry). */
function daysLeft(iso?: string | null): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  return Math.max(0, Math.ceil(ms / (24 * 60 * 60 * 1000)));
}

export default function StoragePlansView() {
  const { t, direction } = useTranslations();
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [submittedPlan, setSubmittedPlan] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [showPlansModal, setShowPlansModal] = useState(false);
  // v134q: subscription duration selected in the modal (monthly/yearly).
  const [duration, setDuration] = useState<'monthly' | 'yearly'>('monthly');

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/storage/check', {
          headers: await getCachedAuthHeaders(),
        });
        const json = await res.json();
        if (json.success) setStatus(json);
      } catch {
        // Silent
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const handleSubscribe = async (plan: StoragePlan) => {
    setSubmitting(plan.id);
    try {
      const res = await fetch('/api/sections/activation-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...await getCachedAuthHeaders() },
        body: JSON.stringify({
          sectionKey: 'files',
          planType: duration, // v134q: the selected subscription duration (monthly/yearly)
          requestType: 'storage_upgrade',
          planId: plan.id,
          notes: t('storagePlans.requestNotes', { name: plan.name, size: formatSize(plan.size_mb, t), duration: duration === 'monthly' ? t('storagePlans.monthly') : t('storagePlans.yearly') }),
        }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(t('storagePlans.requestSent', { name: plan.name }));
        setSubmittedPlan(plan.id);
      } else {
        toast.error(json.error || t('storagePlans.requestFailed'));
      }
    } catch {
      toast.error(t('storagePlans.unexpectedError'));
    } finally {
      setSubmitting(null);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <MascotLoader kind="ai" size={96} />
      </div>
    );
  }

  if (!status) {
    return (
      <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
        {t('storagePlans.loadFailed')}
      </div>
    );
  }

  const { free_quota, upgrade_size, total_quota, used_mb, remaining_mb, pct, is_full } = status;
  const isWarning = pct >= 80;
  const effectiveCollapsed = collapsed && !is_full;
  const hasPlans = status.plans.length > 0;

  // v134q derived values:
  //   - expiryDaysLeft: days remaining on the current subscription (null = permanent/none).
  //   - currentSizeMb: the active (non-expired) upgrade's size — used to
  //     restrict subscribing to SMALLER plans (same size is allowed for renewal).
  //   - hasYearly: whether ANY plan offers a yearly price → controls the
  //     duration toggle visibility.
  const expiryDaysLeft = daysLeft(status.active_upgrade?.expires_at);
  const currentSizeMb = status.active_upgrade?.size_mb ?? 0;
  const hasYearly = status.plans.some(p => p.price_yearly != null);

  // ─── Plan card accent colors (rotating palette) ───
  const planAccents = [
    { bg: 'from-sky-50 to-sky-100/50 dark:from-sky-900/20 dark:to-sky-900/5', icon: 'bg-sky-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-sky-200 dark:ring-sky-800', text: 'text-sky-700 dark:text-foreground', btn: 'bg-sky-600 hover:bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' },
    { bg: 'from-violet-50 to-violet-100/50 dark:from-violet-900/20 dark:to-violet-900/5', icon: 'bg-violet-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-violet-200 dark:ring-violet-800', text: 'text-violet-700 dark:text-foreground', btn: 'bg-violet-600 hover:bg-violet-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' },
    { bg: 'from-emerald-50 to-emerald-100/50 dark:from-emerald-900/20 dark:to-emerald-900/5', icon: 'bg-emerald-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-emerald-200 dark:ring-emerald-800', text: 'text-emerald-700 dark:text-foreground', btn: 'bg-emerald-600 hover:bg-emerald-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' },
    { bg: 'from-amber-50 to-amber-100/50 dark:from-amber-900/20 dark:to-amber-900/5', icon: 'bg-amber-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border', ring: 'ring-amber-200 dark:ring-amber-800', text: 'text-amber-700 dark:text-foreground', btn: 'bg-amber-600 hover:bg-amber-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border' },
  ];

  return (
    <div className="space-y-3" dir={direction}>
      {/* A normal account needs a line, not a card: the space is fine, so the only
          thing worth showing is the number and a way to add more. The full card
          comes back the moment the space is running out. */}
      {!is_full && !isWarning ? (
        <div className="flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <HardDrive className="h-4 w-4 shrink-0 text-sky-600 dark:text-foreground/70" />
            <span className="truncate text-[12px] text-muted-foreground">
              {t('storagePlans.storageSpace')} · {t('storagePlans.usedOf', { used: formatSize(used_mb, t), total: formatSize(total_quota, t) })}
            </span>
          </div>
          {hasPlans && (
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 gap-1 border-sky-300 text-[11px] text-sky-700 hover:bg-sky-50 dark:border-border dark:text-foreground dark:hover:bg-sky-900/20"
              onClick={() => setShowPlansModal(true)}
            >
              <Zap className="h-3 w-3" />
              {t('storagePlans.increaseStorage')}
            </Button>
          )}
        </div>
      ) : (
      <Card className={`border-2 ${is_full ? 'border-rose-300' : isWarning ? 'border-amber-300' : 'border-border/60'}`}>
        <CardContent className="p-4 space-y-3">
          {/* Header row — now with the "{t('storagePlans.increaseStorage')}" button */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className={`flex h-9 w-9 items-center justify-center rounded-lg shrink-0 ${
                is_full ? 'bg-rose-100 dark:bg-white/15 dark:border dark:border-border text-rose-600' :
                isWarning ? 'bg-amber-100 dark:bg-white/15 dark:border dark:border-border text-amber-600' :
                'bg-sky-100 dark:bg-white/15 dark:border dark:border-border text-sky-600'
              }`}>
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-medium truncate">{t('storagePlans.storageSpace')}</p>
                <p className="text-[10px] text-muted-foreground truncate">
                  {t('storagePlans.usedOf', { used: formatSize(used_mb, t), total: formatSize(total_quota, t) })}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {hasPlans && (
                <Button
                  size="sm"
                  variant={is_full ? 'default' : 'outline'}
                  className={`h-7 text-[11px] gap-1 ${
                    is_full
                      ? 'bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300'
                      : 'border-sky-300 text-sky-700 hover:bg-sky-50 dark:border-border dark:text-foreground dark:hover:bg-sky-900/20'
                  }`}
                  onClick={() => setShowPlansModal(true)}
                >
                  <Zap className="h-3 w-3" />
                  {t('storagePlans.increaseStorage')}
                </Button>
              )}
              <button
                onClick={() => setCollapsed(!collapsed)}
                className="text-muted-foreground hover:text-foreground p-1 rounded-md"
                aria-label={effectiveCollapsed ? t('storagePlans.expand') : t('storagePlans.collapse')}
              >
                {effectiveCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {/* Progress bar (hidden when collapsed) */}
          {!effectiveCollapsed && (
            <>
              <div className="space-y-1">
                <Progress
                  value={pct}
                  className={`h-2.5 ${
                    is_full ? '[&>div]:bg-rose-500' :
                    isWarning ? '[&>div]:bg-amber-500' :
                    '[&>div]:bg-emerald-500'
                  }`}
                />
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-muted-foreground">{t('storagePlans.percentUsed', { pct })}</span>
                  <span className={
                    is_full ? 'text-rose-600 font-medium' :
                    isWarning ? 'text-amber-600' :
                    'text-emerald-600'
                  }>
                    {is_full ? t('storagePlans.full') : t('storagePlans.remaining', { size: formatSize(remaining_mb, t) })}
                  </span>
                </div>
              </div>

              {/* Breakdown: free + purchased (+ subscription expiry) */}
              <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="outline" className="text-[9px] bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-white/10 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                  {t('storagePlans.freeLabel')}: {formatSize(free_quota, t)}
                </Badge>
                {upgrade_size > 0 && (
                  <Badge variant="outline" className="text-[9px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-white/10 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                    <Sparkles className="h-2.5 w-2.5 me-0.5" />
                    {t('storagePlans.purchasedLabel')}: +{formatSize(upgrade_size, t)}
                  </Badge>
                )}
                {/* v134q: subscription expiry countdown */}
                {upgrade_size > 0 && expiryDaysLeft != null && (
                  <Badge variant="outline" className={`text-[9px] ${
                    expiryDaysLeft <= 7
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : 'bg-amber-50 text-amber-700 border-amber-200'
                  }`}>
                    <CalendarClock className="h-2.5 w-2.5 me-0.5" />
                    {expiryDaysLeft <= 0
                      ? t('storagePlans.subscriptionExpired')
                      : t('storagePlans.expiresInDays', { count: expiryDaysLeft ?? 0 })}
                  </Badge>
                )}
              </div>

              {/* Full warning */}
              {is_full && (
                <div className="rounded-lg bg-rose-50 dark:bg-rose-500/15 border border-rose-200 dark:border-rose-500/30 p-2.5 flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 text-rose-500 shrink-0" />
                  <span className="text-xs text-rose-700 dark:text-rose-300">
                    {t('storagePlans.fullHint')}
                  </span>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      )}

      {/* ─── Storage Plans Modal ─── */}
      <Dialog open={showPlansModal} onOpenChange={setShowPlansModal}>
        <DialogContent className="max-w-3xl">
          <DialogHeader className="pb-2">
            <DialogTitle className="flex items-center gap-2 text-base">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-sky-500 to-violet-500 text-white dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border">
                <Sparkles className="h-4 w-4" />
              </div>
              {t('storagePlans.upgradeTitle')}
            </DialogTitle>
            <DialogDescription className="text-xs">
              {t('storagePlans.upgradeDesc')}
            </DialogDescription>
          </DialogHeader>

          <DialogScrollArea className="max-h-[70vh]">
            <div className="space-y-3 px-1">
              {/* ─── Current usage summary (compact, inside modal) ─── */}
              <div className="rounded-xl border bg-muted/30 p-3">
                <div className="flex items-center justify-between gap-3 mb-2">
                  <div className="flex items-center gap-2">
                    <HardDrive className={`h-4 w-4 ${
                      is_full ? 'text-rose-500' : isWarning ? 'text-amber-500' : 'text-emerald-500'
                    }`} />
                    <span className="text-xs font-medium">{t('storagePlans.currentUsage')}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {status.active_upgrade && (
                      <Badge variant="outline" className={`text-[9px] ${
                        expiryDaysLeft != null && expiryDaysLeft <= 7
                          ? 'bg-rose-50 text-rose-700 border-rose-200'
                          : 'bg-sky-50 text-sky-700 border-sky-200'
                      }`}>
                        <CheckCircle2 className="h-3 w-3 me-0.5" />
                        {status.active_upgrade.duration_type === 'permanent'
                          ? t('storagePlans.permanentPlan')
                          : expiryDaysLeft != null
                            ? t('storagePlans.activePlanDaysLeft', { count: expiryDaysLeft })
                            : t('storagePlans.activePlan')}
                      </Badge>
                    )}
                  </div>
                </div>
                <Progress
                  value={pct}
                  className={`h-2 ${
                    is_full ? '[&>div]:bg-rose-500' :
                    isWarning ? '[&>div]:bg-amber-500' :
                    '[&>div]:bg-emerald-500'
                  }`}
                />
                <div className="flex items-center justify-between mt-1.5 text-[10px] text-muted-foreground">
                  <span>{t('storagePlans.usedSuffix', { size: formatSize(used_mb, t) })}</span>
                  <span>{t('storagePlans.totalSuffix', { size: formatSize(total_quota, t) })}</span>
                </div>
              </div>

              {/* ─── v134q: Duration toggle (monthly / yearly) ─── */}
              {hasPlans && hasYearly && (
                <div className="flex items-center p-1 rounded-xl bg-muted/60 border gap-1">
                  <button
                    type="button"
                    onClick={() => setDuration('monthly')}
                    className={`flex-1 h-8 rounded-lg text-xs font-medium transition-all ${
                      duration === 'monthly'
                        ? 'bg-background shadow-sm text-foreground border'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t('storagePlans.monthly')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDuration('yearly')}
                    className={`flex-1 h-8 rounded-lg text-xs font-medium transition-all ${
                      duration === 'yearly'
                        ? 'bg-background shadow-sm text-foreground border'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {t('storagePlans.yearly')}
                  </button>
                </div>
              )}

              {/* ─── Plans grid (v134q: compact cards) ─── */}
              <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {status.plans.map((plan, idx) => {
                  const isCurrent = status.active_upgrade?.plan_id === plan.id;
                  const isSubmitted = submittedPlan === plan.id;
                  const accent = planAccents[idx % planAccents.length];
                  const { value, unit } = splitSize(plan.size_mb, t);

                  // v134q: restrict plans SMALLER than the current active
                  // upgrade. Same size is allowed (renewal/extension).
                  const isSmaller = currentSizeMb > 0 && plan.size_mb < currentSizeMb;
                  // Yearly selected but this plan has no yearly price.
                  const yearlyUnavailable = duration === 'yearly' && plan.price_yearly == null;
                  const planPrice = duration === 'yearly'
                    ? plan.price_yearly
                    : (plan.price_monthly ?? plan.price);
                  const isRenewal = !isCurrent && currentSizeMb > 0 && plan.size_mb === currentSizeMb;

                  return (
                    <Card
                      key={plan.id}
                      className={`relative overflow-hidden transition-all ${
                        isCurrent
                          ? `ring-2 ${accent.ring} bg-gradient-to-br ${accent.bg}`
                          : isSmaller
                            ? 'opacity-55'
                            : 'hover:shadow-md hover:border-sky-200'
                      }`}
                    >
                      <CardContent className="p-2.5 space-y-2">
                        {/* Size row */}
                        <div className="flex items-center gap-2">
                          <div className={`flex h-7 w-7 items-center justify-center rounded-md ${accent.icon} text-white shrink-0`}>
                            <HardDrive className="h-3.5 w-3.5" />
                          </div>
                          <div className="min-w-0">
                            <p className={`text-sm font-bold leading-tight ${accent.text}`} dir="ltr">
                              {value} <span className="text-[9px] font-medium">{unit}</span>
                            </p>
                            {plan.name_en && (
                              <p className="text-[9px] text-muted-foreground truncate" dir="ltr">{plan.name_en}</p>
                            )}
                          </div>
                        </div>

                        {/* Price + duration */}
                        <div className="text-center leading-tight">
                          {yearlyUnavailable ? (
                            <span className="text-[10px] text-muted-foreground">{t('storagePlans.notAvailableYearly')}</span>
                          ) : (
                            <>
                              <span className={`text-base font-bold ${accent.text}`}>
                                {Number(planPrice ?? 0).toFixed(0)}
                              </span>
                              <span className="text-[9px] text-muted-foreground ms-0.5">{plan.currency}</span>
                              <span className="text-[9px] text-muted-foreground block">
                                / {duration === 'monthly' ? t('storagePlans.perMonth') : t('storagePlans.perYear')}
                              </span>
                            </>
                          )}
                        </div>

                        {/* Action area */}
                        {isCurrent ? (
                          <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200 w-full justify-center py-1 text-[9px] dark:bg-white/10 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                            <CheckCircle2 className="h-3 w-3 me-0.5" />
                            {status.active_upgrade?.duration_type === 'permanent'
                              ? t('storagePlans.yourCurrentPlanPermanent')
                              : expiryDaysLeft != null
                                ? t('storagePlans.yourCurrentPlanDays', { count: expiryDaysLeft })
                                : t('storagePlans.yourCurrentPlan')}
                          </Badge>
                        ) : isSubmitted ? (
                          <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 w-full justify-center py-1 text-[9px] dark:bg-white/10 dark:text-foreground dark:border-border dark:bg-white/10 dark:border dark:border-border">
                            <Clock className="h-3 w-3 me-0.5" />
                            {t('storagePlans.requestSubmitted')}
                          </Badge>
                        ) : isSmaller ? (
                          <Badge variant="outline" className="bg-muted text-muted-foreground border-border w-full justify-center py-1 text-[9px]">
                            {t('storagePlans.lessThanCurrent')}
                          </Badge>
                        ) : yearlyUnavailable ? (
                          <Badge variant="outline" className="bg-muted text-muted-foreground border-border w-full justify-center py-1 text-[9px]">
                            {t('storagePlans.monthlyOnly')}
                          </Badge>
                        ) : (
                          <Button
                            className={`w-full h-7 text-[10px] gap-1 ${accent.btn}`}
                            size="sm"
                            disabled={submitting === plan.id}
                            onClick={() => handleSubscribe(plan)}
                          >
                            {submitting === plan.id
                              ? <Loader2 className="h-3 w-3 animate-spin" />
                              : <><Plus className="h-3 w-3" />{isRenewal ? t('storagePlans.renew') : t('storagePlans.subscribe')}</>}
                          </Button>
                        )}
                      </CardContent>
                    </Card>
                  );
                })}
              </div>

              {/* Empty state */}
              {status.plans.length === 0 && (
                <div className="text-center py-8">
                  <HardDrive className="h-10 w-10 text-muted-foreground/40 mx-auto mb-2" />
                  <p className="text-sm text-muted-foreground">{t('storagePlans.noPlansAvailable')}</p>
                  <p className="text-[10px] text-muted-foreground/70 mt-1">{t('storagePlans.contactAdmin')}</p>
                </div>
              )}
            </div>
          </DialogScrollArea>
        </DialogContent>
      </Dialog>
    </div>
  );
}
