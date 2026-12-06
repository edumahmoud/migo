'use client';

import { motion } from 'framer-motion';
import { Database, AlertTriangle, RefreshCw, X } from 'lucide-react';
import { useTranslations } from '@/i18n/use-translations';
import { BrandLogo } from '@/components/shared/brand-logo';

const REQUIRED_ENV_VARS = [
  'NEXT_PUBLIC_SUPABASE_URL',
  'NEXT_PUBLIC_SUPABASE_ANON_KEY',
  'SUPABASE_SERVICE_ROLE_KEY',
];

function getMissingEnvVars(): string[] {
  if (typeof window === 'undefined') return [];

  // NEXT_PUBLIC_ vars are available on the client
  const missing: string[] = [];

  if (!process.env.NEXT_PUBLIC_SUPABASE_URL) {
    missing.push('NEXT_PUBLIC_SUPABASE_URL');
  }
  if (!process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    missing.push('NEXT_PUBLIC_SUPABASE_ANON_KEY');
  }

  // SUPABASE_SERVICE_ROLE_KEY is server-only, so we can't check it on the client.
  // If the public vars are missing, we know configuration is incomplete.
  // We'll still show it in the list as informational.
  if (missing.length > 0) {
    missing.push('SUPABASE_SERVICE_ROLE_KEY');
  }

  return missing;
}

export default function SupabaseConfigError() {
  const { t, direction } = useTranslations('common');
  const missingVars = getMissingEnvVars();
  const hasMissingVars = missingVars.length > 0;

  const handleRetry = () => {
    window.location.reload();
  };

  const handleExit = () => {
    try {
      window.close();
    } catch {
      // Fallback: try to navigate away
      window.location.href = 'about:blank';
    }
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center bg-gradient-to-br from-sky-50 via-white to-teal-50 dark:from-slate-900 dark:via-card dark:to-teal-900 p-4"
      dir={direction}
    >
      {/* Background decoration */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-40 -end-40 w-80 h-80 bg-sky-100/40 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm rounded-full blur-3xl" />
        <div className="absolute -bottom-40 -start-40 w-80 h-80 bg-teal-100/40 dark:bg-none dark:bg-card/60 dark:backdrop-blur-sm rounded-full blur-3xl" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 30, scale: 0.95 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.5, ease: 'easeOut' as const }}
        className="relative z-10 w-full max-w-md mx-auto"
      >
        <div className="bg-white/90 dark:bg-none dark:bg-card/90 backdrop-blur-sm rounded-3xl shadow-xl border border-sky-100/50 dark:border-border p-8 text-center">
          {/* Brand icon — institution logo if available */}
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ delay: 0.2, type: 'spring', stiffness: 200 }}
            className="mx-auto mb-4"
          >
            <BrandLogo size="md" />
          </motion.div>

          {/* Error icon */}
          <motion.div
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ delay: 0.3, type: 'spring', stiffness: 200 }}
            className="mx-auto mb-5 flex h-20 w-20 items-center justify-center rounded-2xl bg-red-50 ring-4 ring-red-100/50 dark:bg-red-500/15 dark:ring-white/10"
          >
            <Database className="h-10 w-10 text-red-500" />
          </motion.div>

          {/* Title */}
          <motion.h1
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.4 }}
            className="text-xl font-bold text-gray-900 dark:text-foreground mb-2"
          >
            {t('dbConnectionError')}
          </motion.h1>

          {/* Description */}
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 0.5 }}
            className="text-sm text-gray-500 dark:text-muted-foreground mb-5 leading-relaxed"
          >
            {t('dbConnectionErrorDesc')}
          </motion.p>

          {/* Missing env vars section */}
          {hasMissingVars && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.6 }}
              className="mb-6 rounded-xl border border-amber-200 bg-amber-50 p-4 text-end dark:border-amber-500/30 dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border"
            >
              <div className="flex items-center gap-2 mb-2">
                <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 dark:text-foreground" />
                <p className="text-sm font-bold text-amber-800 dark:text-foreground">
                  {t('missingEnvVars')}
                </p>
              </div>
              <ul className="space-y-1.5 ms-6">
                {missingVars.map((varName) => (
                  <li key={varName} className="flex items-center gap-2 text-xs text-amber-700 dark:text-foreground">
                    <span className="h-1.5 w-1.5 rounded-full bg-amber-500 shrink-0 dark:bg-white/10 dark:border dark:border-border" />
                    <code className="font-mono bg-amber-100/80 px-1.5 py-0.5 rounded text-amber-900 dark:text-foreground dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border">
                      {varName}
                    </code>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-amber-600 mt-3 leading-relaxed dark:text-foreground">
                {t('addVarsInFile')} <code className="font-mono bg-amber-100/80 px-1 py-0.5 rounded dark:bg-amber-500/15 dark:bg-white/10 dark:border dark:border-border">.env.local</code>  {t('restartApp')}
              </p>
            </motion.div>
          )}

          {/* Connection issue note (when vars exist but still can't connect) */}
          {!hasMissingVars && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.6 }}
              className="mb-6 rounded-xl border border-sky-200 bg-sky-50 p-4 text-end dark:border-border dark:bg-sky-500/15 dark:bg-white/10 dark:border dark:border-border"
            >
              <p className="text-sm text-sky-900 leading-relaxed dark:text-foreground">
                {t('envVarsSetConnectionIssue')}
              </p>
            </motion.div>
          )}

          {/* Action buttons */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.7 }}
            className="flex flex-col sm:flex-row items-center justify-center gap-3"
          >
            <button
              onClick={handleRetry}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-l from-sky-700 to-teal-600 px-6 py-2.5 text-sm font-semibold text-white shadow-lg shadow-sky-600/25 hover:from-sky-800 hover:to-teal-700 active:from-sky-900 active:to-teal-800 transition-all duration-300 w-full sm:w-auto dark:bg-none dark:bg-card/60 dark:backdrop-blur-md dark:border dark:border-border dark:shadow-md dark:shadow-black/20"
            >
              <RefreshCw className="h-4 w-4" />
              {t('retry')}
            </button>

            <button
              onClick={handleExit}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-white dark:bg-none dark:bg-card border border-gray-200 dark:border-border px-6 py-2.5 text-sm font-semibold text-gray-700 dark:text-foreground shadow-sm hover:bg-gray-50 dark:hover:bg-muted/50 active:bg-gray-100 dark:active:bg-muted transition-all duration-200 w-full sm:w-auto"
            >
              <X className="h-4 w-4" />
              {t('exit')}
            </button>
          </motion.div>
        </div>

        {/* Footer branding */}
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1 }}
          className="text-center text-xs text-gray-400 dark:text-muted-foreground mt-4"
        >
          {t('appName')} — {t('smartPlatform')}
        </motion.p>
      </motion.div>
    </div>
  );
}
