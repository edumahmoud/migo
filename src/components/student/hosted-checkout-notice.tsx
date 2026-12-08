'use client';

/**
 * "This payment finishes on the gateway's page" — the notice a student sees
 * before the app sends them out to pay.
 *
 * It exists because not every gateway can take a card inside the app. The
 * capability layer decides that (`resolveEmbeddedCheckout`); this component is
 * how the decision reaches the student. It is deliberately a step of its own:
 * navigating away without a word looks like the app jumping to a stranger.
 */

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslations } from '@/i18n/use-translations';

export interface HostedCheckoutNoticeProps {
  open: boolean;
  /** Continue to the gateway's hosted payment page. */
  onContinue: () => void;
  /** Stay on the summary. */
  onClose: () => void;
  /** Which gateway takes the payment, shown in the body (never hard-coded). */
  gatewayName?: string | null;
}

// Display names for the gateways we can send a student to. Anything else falls
// back to its own identifier so the copy stays right for a new provider.
const GATEWAY_LABELS: Record<string, string> = {
  kashier: 'كاشير',
  paymob: 'Paymob',
  fawry: 'فوري',
  xpay: 'XPay',
};

export default function HostedCheckoutNotice({ open, onContinue, onClose, gatewayName }: HostedCheckoutNoticeProps) {
  const { t, direction } = useTranslations();
  const gateway = GATEWAY_LABELS[(gatewayName ?? '').toLowerCase()] ?? gatewayName ?? '';

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent dir={direction} className="sm:max-w-md" showCloseButton={false}>
        <DialogTitle className="text-[18px] font-bold text-gray-900 dark:text-foreground">
          {t('paymentSummary.inApp.hostedTitle')}
        </DialogTitle>
        <DialogDescription className="text-[14px] leading-relaxed text-gray-600 dark:text-muted-foreground">
          {t('paymentSummary.inApp.hostedBody', { gateway })}
        </DialogDescription>
        <div className="mt-4 space-y-2">
          <Button
            className="h-14 w-full bg-teal-600 text-[17px] font-bold text-white hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-0"
            onClick={onContinue}
          >
            {t('paymentSummary.inApp.hostedContinue')}
          </Button>
          <button
            type="button"
            onClick={onClose}
            className="w-full py-2 text-[14px] font-semibold text-gray-500 underline underline-offset-4 dark:text-muted-foreground"
          >
            {t('paymentSummary.inApp.hostedCancel')}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
