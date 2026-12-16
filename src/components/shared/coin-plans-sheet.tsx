'use client';

import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { X } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { useLocaleStore } from '@/i18n/locale-store';
import CoinsSection from '@/components/shared/coins-section';

/**
 * The buy-coins sheet the header chip opens.
 *
 * WHY a sheet and not a page: a top-up is a detour, not a destination. Opening the plans over
 * whatever the user was reading keeps their place, and the same package cards and the same
 * checkout sheet do the work, so there is one buy flow in the codebase, not two.
 */
export default function CoinPlansSheet({
  open,
  onClose,
  onCredited,
}: {
  open: boolean;
  onClose: () => void;
  onCredited?: () => void;
}) {
  const { t } = useTranslations();
  const { direction } = useLocaleStore();

  // While the sheet is open the page behind must not scroll: a fixed overlay covers the viewport,
  // so a scrolled body shows past its edge and looks like the backdrop stopped short.
  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previous; };
  }, [open]);

  // Escape closes it, like every other sheet in the app.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Portalled to the body: the header this sheet is launched from creates its own stacking context,
  // so a sheet rendered inside it could sit under app chrome such as the install banner.
  if (typeof document === 'undefined') return null;

  return createPortal(
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[60] flex h-[100dvh] w-full items-end justify-center overflow-hidden sm:items-center"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.12 }}
          dir={direction}
        >
          {/* Tap outside closes */}
          <button
            aria-label={t('common.close')}
            onClick={onClose}
            className="absolute inset-0 bg-black/40"
          />
          <motion.div
            role="dialog"
            aria-modal="true"
            initial={{ y: 24, opacity: 0, scale: 0.99 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 16, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="relative z-10 flex max-h-[88vh] w-full max-w-lg flex-col rounded-t-2xl border bg-background shadow-xl sm:max-h-[80vh] sm:rounded-2xl"
          >
            {/* The header stays put; only the plans below it scroll, so the close control is always reachable. */}
            <div className="flex shrink-0 items-center justify-between border-b px-4 py-3">
              <p className="text-sm font-semibold text-foreground">{t('coins.balance')}</p>
              <button
                onClick={onClose}
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              <CoinsSection compact onCredited={onCredited} />
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
