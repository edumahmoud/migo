'use client';

import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { useTranslations } from '@/i18n/use-translations';

// -------------------------------------------------------
// Types
// -------------------------------------------------------
interface StatCardProps {
  icon: React.ReactNode;
  label: string;
  value: ReactNode;
  /**
   * Kept so the call sites do not change, but no longer paints the card: a
   * colour per number is decoration, not information. One colour, always.
   */
  color?: 'ocean' | 'amber' | 'rose' | 'teal' | 'violet' | 'sky';
  /** Optional line under the value, inside the card (a change note, a breakdown). */
  footnote?: ReactNode;
  /** Optional block at the far end of the card. */
  trailing?: ReactNode;
  /**
   * The one number the screen is about. It is the only card that carries the
   * accent and the only one at the larger size; everything else is secondary.
   */
  primary?: boolean;
  /** A negative figure keeps its own colour so the sign is not lost. */
  tone?: 'default' | 'negative';
  /** Grid placement for the card itself, e.g. a row span in a fixed column grid. */
  className?: string;
  /**
   * A trend line drawn inside the card, under the number. The numbers come from
   * the same period as the value, so the shape and the figure always agree.
   */
  sparkline?: ReactNode;
  /** How loud the figure is. 'lg' is for screens where the number is the point. */
  valueSize?: 'md' | 'lg';
  /**
   * Overrides the primary card's figure size. The default stays for every other
   * screen; a card that spans the phone width can use a smaller step there.
   */
  primaryValueClassName?: string;
  /**
   * Overrides a secondary card's figure size. Used where the figure carries a
   * currency that must stay on the same line at phone widths.
   */
  valueClassName?: string;
}

// -------------------------------------------------------
// Component
// -------------------------------------------------------
/**
 * One number, one weight. The icon is a quiet mark beside the label rather than
 * a coloured tile, the figure is the only thing that is loud, and the card is a
 * hairline outline instead of a floating panel — a shadow is for what sits
 * above the page, not for a box that is part of it.
 */
export default function StatCard({
  icon,
  label,
  value,
  footnote,
  trailing,
  primary = false,
  tone = 'default',
  className,
  sparkline,
  valueSize = 'md',
  primaryValueClassName,
  valueClassName,
}: StatCardProps) {
  const { direction } = useTranslations();

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
      className={`h-full ${className ?? ''}`}
    >
      <div
        dir={direction}
        className={`flex h-full flex-col justify-between gap-3 rounded-lg border ${
          primary
            ? 'border-teal-700 bg-teal-700 px-4 py-4 text-white sm:px-5 sm:py-5 dark:border-teal-700 dark:bg-teal-900'
            : 'border-border bg-card px-3.5 py-3'
        }`}
      >
        <div className={`flex items-center gap-1.5 ${primary ? 'text-teal-50' : 'text-muted-foreground'}`}>
          <span className={`shrink-0 ${primary ? 'text-white' : 'text-teal-700 dark:text-teal-400'}`}>{icon}</span>
          <span className={`truncate font-medium leading-snug ${primary ? 'text-sm' : 'text-xs'}`}>{label}</span>
        </div>

        <div className="flex items-end justify-between gap-2">
          <span
            className={`font-semibold leading-none tabular-nums ${
              primary
                ? `text-white ${primaryValueClassName ?? 'text-5xl sm:text-6xl'}`
                : tone === 'negative'
                  ? `${valueClassName ?? (valueSize === 'lg' ? 'text-3xl sm:text-4xl' : 'text-2xl sm:text-3xl')} text-rose-600 dark:text-rose-400`
                  : `${valueClassName ?? (valueSize === 'lg' ? 'text-3xl sm:text-4xl' : 'text-2xl sm:text-3xl')} text-teal-800 dark:text-teal-300`
            }`}
          >
            {value ?? 0}
          </span>
          {trailing && <div className="shrink-0 pb-0.5">{trailing}</div>}
        </div>

        {sparkline && (
          <div className={`-mb-0.5 ${primary ? 'text-teal-50' : 'text-muted-foreground'}`} aria-hidden="true">
            {sparkline}
          </div>
        )}

        {footnote && (
          <div className={`text-[11px] leading-snug ${primary ? 'text-teal-50' : 'text-muted-foreground'}`}>{footnote}</div>
        )}
      </div>
    </motion.div>
  );
}
