'use client';

import { useEffect } from 'react';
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

  // Escape closes it, like every other sheet in the app.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center"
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
            className="relative z-10 w-full max-w-lg rounded-t-2xl border bg-background p-4 shadow-xl sm:rounded-2xl"
          >
            <div className="mb-3 flex items-center justify-between">
              <p className="text-sm font-semibold text-foreground">{t('coins.balance')}</p>
              <button
                onClick={onClose}
                aria-label={t('common.close')}
                className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="max-h-[70vh] overflow-y-auto">
              <CoinsSection compact onCredited={onCredited} />
            </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
