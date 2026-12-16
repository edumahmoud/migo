'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { GoldCoin, CoinTrio } from '@/components/shared/coin-art';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import KashierCheckoutSheet from '@/components/student/kashier-checkout-sheet';
import { kashierSessionUrl, parseKashierSessionUrl, type IframeCheckout } from '@/lib/payment/in-app-checkout';
import { primeCoinsEnabled } from '@/lib/use-coins-enabled';
import { useTranslations } from '@/i18n/use-translations';

/**
 * «الكوينز» — the user's balance and the published packages.
 * Buying creates a coin order on the Coins rail only: nothing here touches a course, an
 * enrolment or a subscription. In sandbox the checkout link leads to the test payment page.
 */

interface PackageRow {
  id: string;
  name: string;
  coins: number;
  price_egp: number;
  currency: string;
  sort_order: number;
}


/**
 * A package title that only restates the amount («باقة ١٠٠ كوين») adds nothing next to the number
 * itself, so it is dropped; anything else — «باقة الطلاب», «عرض الشهر» — still shows.
 */
function titleAddsInformation(pkg: PackageRow): boolean {
  const normalized = pkg.name
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\s,،]/g, ' ');
  const numbers = normalized.match(/\d+/g) ?? [];
  const rest = normalized
    .replace(/\d+/g, ' ')
    .replace(/كوين|كوينز|coin|coins/gi, ' ')
    .replace(/باقة|باقه|package/gi, ' ')
    .trim();
  return !(numbers.length === 1 && Number(numbers[0]) === pkg.coins && rest.length === 0);
}

export default function CoinsSection({
  preview,
  compact = false,
  onCredited,
}: {
  preview?: { balance: number; packages: PackageRow[] };
  /** Compact: the plans only, for the header sheet — no balance card, no explainer. */
  compact?: boolean;
  /** Fired when a top-up actually credits, so the header chip can refresh. */
  onCredited?: () => void;
} = {}) {
  const { t, locale } = useTranslations();
  const [balance, setBalance] = useState<number | null>(preview ? preview.balance : null);
  const [packages, setPackages] = useState<PackageRow[]>(preview?.packages ?? []);
  const [loading, setLoading] = useState(!preview);
  const [buying, setBuying] = useState<string | null>(null);
  /** Price order chosen by the user; null keeps the catalogue's own order. */
  const [sortDir, setSortDir] = useState<'asc' | 'desc' | null>(null);
  // The gateway's own page opens inside the app, in the same sheet the course checkout uses —
  // a coin top-up must not send the buyer to a bare page of ours.
  const [sheet, setSheet] = useState<{ checkout: IframeCheckout; orderId: string; label: string; amount: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const headers = await getCachedAuthHeaders();
      // One round trip for the whole surface. The balance must never wait on a settlement, so the
      // settle call runs alongside the read and only a real credit triggers a re-read.
      const overviewPromise = fetch('/api/coins/overview', { headers })
        .then((res) => res.json())
        .catch(() => null);
      const settlePromise = fetch('/api/coins/settle-pending', { method: 'POST', headers })
        .then((res) => res.json())
        .catch(() => null);

      const overview = (await overviewPromise) as { balance?: number; packages?: PackageRow[]; enabled?: boolean } | null;
      if (overview) {
        setBalance(Number(overview.balance ?? 0));
        setPackages(overview.packages ?? []);
        if (overview.enabled === true) primeCoinsEnabled(true);
        setLoading(false);
      }

      const settled = (await settlePromise) as { credited?: number } | null;
      if (settled && Number(settled.credited ?? 0) > 0) {
        const res = await fetch('/api/coins/balance', { headers }).catch(() => null);
        if (res?.ok) {
          const json = (await res.json()) as { balance?: number };
          setBalance(Number(json.balance ?? 0));
        }
      }
    } catch {
      toast.error(t('coins.loadError'));
    } finally {
      setLoading(false);
    }
  }, []);

  // The balance moves while this page is open (a payment finishing, a metered tool elsewhere):
  // a slow read keeps it honest. It runs only while the tab is visible and never shows a loader.
  const refreshSilently = useCallback(async () => {
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/coins/overview', { headers });
      if (!res.ok) return;
      const json = (await res.json()) as { balance?: number };
      if (typeof json.balance === 'number') setBalance(json.balance);
    } catch {
      // A background refresh that fails stays quiet; the visible figure is the last real read.
    }
  }, []);

  useEffect(() => { if (!preview) void load(); }, [load, preview]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshSilently();
    }, 20000);
    return () => window.clearInterval(timer);
  }, [refreshSilently]);

  async function buy(pkg: PackageRow) {
    setBuying(pkg.id);
    try {
      const res = await fetch('/api/coins/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await getCachedAuthHeaders()) },
        body: JSON.stringify({ packageId: pkg.id }),
      });
      const json = (await res.json()) as {
        success?: boolean;
        mode?: 'mock' | 'provider';
        order?: { id?: string; checkout_url?: string };
        error?: string;
      };
      if (!res.ok || !json.success || !json.order?.checkout_url) {
        toast.error(json.error ?? t('coins.checkoutError'));
        return;
      }
      // A gateway that hosts its own page goes in the sheet; the mock page (fixtures only) and any
      // provider we cannot embed keep the plain redirect.
      const session = parseKashierSessionUrl(json.order.checkout_url);
      if (json.mode === 'provider' && session && json.order.id) {
        setSheet({
          checkout: {
            provider: 'kashier',
            session_id: session.sessionId,
            session_url: kashierSessionUrl(session.sessionId, session.mode),
          },
          orderId: json.order.id,
          label: pkg.name,
          amount: `${pkg.price_egp.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-US')} ${pkg.currency === 'EGP' ? t('coins.egp') : pkg.currency}`,
        });
        return;
      }
      if (json.mode === 'mock') {
        // Be explicit: this is a test payment, not a real gateway.
        toast.warning(t('coins.sandboxNotice'));
      }
      window.location.assign(json.order.checkout_url);
    } catch {
      toast.error(t('coins.checkoutError'));
    } finally {
      setBuying(null);
    }
  }

  return (
    <section dir="rtl" className="space-y-4">
      {sheet && (
        <KashierCheckoutSheet
          checkout={sheet.checkout}
          orderId={sheet.orderId}
          confirmEndpoint="/api/coins/verify"
          courseLabel={sheet.label}
          amountLabel={sheet.amount}
          onPaid={() => {
            setSheet(null);
            toast.success(t('coins.credited'));
            void load();
            onCredited?.();
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {compact ? null : (
      <div className="rounded-2xl border border-sky-200 bg-white p-5 shadow-sm">
        <div className="flex items-center gap-4">
          <CoinTrio size={50} className="shrink-0" />
          <div className="min-w-0">
            <p className="text-sm text-slate-500">{t('coins.balance')}</p>
            <p className="flex items-baseline gap-1.5 text-3xl font-bold tabular-nums text-slate-900">
              {loading ? '…' : (balance ?? 0).toLocaleString('ar-EG')}
              <span className="text-sm font-medium text-slate-500">{t('coins.unit')}</span>
            </p>
          </div>
        </div>
        <p className="mt-3 text-xs leading-5 text-slate-500">
          {t('coins.explainer')}
        </p>
      </div>
      )}

      {/* The list scrolls inside a fixed height, so the sheet never grows with the catalogue. */}
      {packages.length > 1 ? (
        <div className="flex items-center justify-end gap-1.5">
          <span className="text-xs text-slate-500">{t('coins.sortLabel')}</span>
          <button
            onClick={() => setSortDir(sortDir === 'asc' ? null : 'asc')}
            aria-pressed={sortDir === 'asc'}
            className={`rounded-full border px-2.5 py-1 text-xs ${sortDir === 'asc' ? 'border-sky-500 bg-sky-50 text-sky-700' : 'border-slate-200 text-slate-600'}`}
          >
            {t('coins.sortPriceAsc')}
          </button>
          <button
            onClick={() => setSortDir(sortDir === 'desc' ? null : 'desc')}
            aria-pressed={sortDir === 'desc'}
            className={`rounded-full border px-2.5 py-1 text-xs ${sortDir === 'desc' ? 'border-sky-500 bg-sky-50 text-sky-700' : 'border-slate-200 text-slate-600'}`}
          >
            {t('coins.sortPriceDesc')}
          </button>
        </div>
      ) : null}

      <div className="max-h-[46vh] overflow-y-auto overscroll-contain pe-1 sm:max-h-[420px]">
      <div className={compact ? 'grid gap-2' : 'grid gap-3 sm:grid-cols-2'}>
        {(sortDir === null
          ? packages
          : [...packages].sort((a, b) => (sortDir === 'asc' ? a.price_egp - b.price_egp : b.price_egp - a.price_egp))
        ).map((pkg) => (compact ? (
          // Compact card for the header sheet: one line per package: coin art, amount, price and buy
          // on the same row, so both packages fit on a 390px screen without scrolling to reach one.
          <div
            key={pkg.id}
            className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-2.5 py-2 shadow-sm transition hover:border-sky-300"
          >
            <CoinTrio size={26} className="shrink-0" />
            {/* The package name is what tells «البداية» from «السوبر», so it stays on the card; it
                truncates rather than pushing the price or the buy button out of the row. */}
            <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-600" title={pkg.name}>
              {pkg.name}
            </span>
            <p className="flex shrink-0 items-baseline gap-1">
              <span className="text-base font-bold tabular-nums leading-none text-slate-900">
                {pkg.coins.toLocaleString('ar-EG')}
              </span>
              <span className="text-[11px] font-medium text-slate-500">{t('coins.unit')}</span>
            </p>
            <p className="shrink-0 text-sm font-semibold tabular-nums text-sky-700">
              {pkg.price_egp.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-US')} {pkg.currency === 'EGP' ? t('coins.egp') : pkg.currency}
            </p>
            <button
              onClick={() => buy(pkg)}
              disabled={buying === pkg.id}
              aria-label={t('coins.buyAria', { name: pkg.name })}
              className="flex shrink-0 items-center justify-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-sky-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 disabled:opacity-60"
            >
              {buying === pkg.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
              {t('coins.buy')}
            </button>
          </div>
        ) : (
          <div
            key={pkg.id}
            className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm transition hover:border-sky-300 hover:shadow-md"
          >
            <div className="flex items-center gap-2.5">
              <CoinTrio size={34} className="shrink-0" />
              <div className="min-w-0 flex-1">
                {titleAddsInformation(pkg) ? (
                  <p className="truncate text-sm font-medium text-slate-500">{pkg.name}</p>
                ) : null}
                <p className="flex items-baseline gap-1.5">
                  <span className="text-xl font-bold tabular-nums leading-tight text-slate-900">
                    {pkg.coins.toLocaleString('ar-EG')}
                  </span>
                  <span className="text-sm font-medium text-slate-500">{t('coins.unit')}</span>
                </p>
              </div>
            </div>
            <div className="mt-2.5 flex items-center justify-between gap-3 border-t border-slate-100 pt-2.5">
              <p className="text-sm font-semibold tabular-nums text-sky-700">
                {pkg.price_egp.toLocaleString(locale === 'ar' ? 'ar-EG' : 'en-US')} {pkg.currency === 'EGP' ? t('coins.egp') : pkg.currency}
              </p>
              <button
                onClick={() => buy(pkg)}
                disabled={buying === pkg.id}
                aria-label={t('coins.buyAria', { name: pkg.name })}
                className="flex min-w-[96px] items-center justify-center gap-2 rounded-xl bg-sky-600 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:bg-sky-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 focus-visible:ring-offset-2 disabled:opacity-60"
              >
                {buying === pkg.id ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {t('coins.buy')}
              </button>
            </div>
          </div>
        )))}
        {!loading && packages.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-slate-300 p-4 text-sm text-slate-500">
            {t('coins.empty')}
          </p>
        ) : null}
      </div>
      </div>
    </section>
  );
}
