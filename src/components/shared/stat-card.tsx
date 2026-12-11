'use client';

import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Card, CardContent } from '@/components/ui/card';
import { useTranslations } from '@/i18n/use-translations';

// -------------------------------------------------------
// Types
// -------------------------------------------------------
interface StatCardProps {
  icon: React.ReactNode;
  label: string;
  value: ReactNode;
  color: 'ocean' | 'amber' | 'rose' | 'teal' | 'violet' | 'sky';
  /** Optional line under the value, inside the card (a change badge, a breakdown). */
  footnote?: ReactNode;
  /** Optional block at the far end of the card (a big change badge). */
  trailing?: ReactNode;
}

// -------------------------------------------------------
// Color map – each card gets a distinct, vibrant identity
// -------------------------------------------------------
const colorMap = {
  ocean: {
    gradient: 'from-sky-500 to-sky-700',
    iconBg: 'bg-white/25',
    iconText: 'text-white',
    valueText: 'text-white',
    labelText: 'text-sky-100',
    cardBg: 'bg-sky-700 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    border: 'border-sky-400',
    shadow: 'shadow-sky-200/50 hover:shadow-sky-300/60',
  },
  teal: {
    gradient: 'from-teal-500 to-teal-600',
    iconBg: 'bg-white/25',
    iconText: 'text-white',
    valueText: 'text-white',
    labelText: 'text-teal-100',
    cardBg: 'bg-teal-600 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    border: 'border-teal-400',
    shadow: 'shadow-teal-200/50 hover:shadow-teal-300/60',
  },
  amber: {
    gradient: 'from-amber-400 to-amber-500',
    iconBg: 'bg-white/25',
    iconText: 'text-white',
    valueText: 'text-white',
    labelText: 'text-amber-100',
    cardBg: 'bg-amber-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    border: 'border-amber-300',
    shadow: 'shadow-amber-200/50 hover:shadow-amber-300/60',
  },
  rose: {
    gradient: 'from-rose-400 to-rose-500',
    iconBg: 'bg-white/25',
    iconText: 'text-white',
    valueText: 'text-white',
    labelText: 'text-rose-100',
    cardBg: 'bg-rose-500 dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30',
    border: 'border-rose-300',
    shadow: 'shadow-rose-200/50 hover:shadow-rose-300/60',
  },
  violet: {
    gradient: 'from-violet-500 to-violet-600',
    iconBg: 'bg-white/25',
    iconText: 'text-white',
    valueText: 'text-white',
    labelText: 'text-violet-100',
    cardBg: 'bg-violet-600 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    border: 'border-violet-400',
    shadow: 'shadow-violet-200/50 hover:shadow-violet-300/60',
  },
  sky: {
    gradient: 'from-sky-400 to-sky-500',
    iconBg: 'bg-white/25',
    iconText: 'text-white',
    valueText: 'text-white',
    labelText: 'text-sky-100',
    cardBg: 'bg-sky-500 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border',
    border: 'border-sky-300',
    shadow: 'shadow-sky-200/50 hover:shadow-sky-300/60',
  },
} as const;

// -------------------------------------------------------
// Component
// -------------------------------------------------------
export default function StatCard({ icon, label, value, color, footnote, trailing }: StatCardProps) {
  const { direction } = useTranslations();
  const colors = colorMap[color];

  return (
    <motion.div
      whileHover={{ scale: 1.04, y: -4 }}
      whileTap={{ scale: 0.97 }}
      transition={{ type: 'spring', stiffness: 400, damping: 22 }}
      className="group h-full"
    >
      <Card
        className={`h-full ${colors.cardBg} ${colors.border} ${colors.shadow} transition-all duration-200 shadow-md hover:shadow-lg cursor-default border-0 dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border dark:shadow-none dark:hover:shadow-none`}
        dir={direction}
      >
        <CardContent className="flex items-center gap-3 p-3 sm:p-4">
          {/* Icon */}
          <div
            className={`flex h-9 w-9 sm:h-10 sm:w-10 shrink-0 items-center justify-center rounded-lg ${colors.iconBg} dark:bg-white/10 backdrop-blur-sm transition-transform duration-200 group-hover:scale-110`}
          >
            <span className={`${colors.iconText} dark:text-foreground`}>{icon}</span>
          </div>

          {/* Label & Value */}
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 text-start">
            <span className={`text-xs sm:text-sm font-medium leading-snug break-words ${colors.labelText} dark:text-muted-foreground`}>{label}</span>
            <span className={`text-lg sm:text-xl font-bold leading-tight ${colors.valueText} dark:text-foreground`}>
              {value ?? 0}
            </span>
            {footnote && <div className="mt-1">{footnote}</div>}
          </div>

          {/* Far end of the card (RTL: the left side), for a change badge. */}
          {trailing && <div className="ms-auto shrink-0">{trailing}</div>}
        </CardContent>
      </Card>
    </motion.div>
  );
}
