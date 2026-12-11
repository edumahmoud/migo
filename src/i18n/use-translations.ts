'use client';

import { useCallback } from 'react';
import { useTranslations as useNextIntlTranslations } from 'next-intl';
import { useLocaleStore } from './locale-store';
import { useAuthStore } from '@/stores/auth-store';
import { applyVocabulary, vocabularyForTitle } from '@/lib/vocabulary';
import { useVocabularyTitle } from '@/lib/vocabulary-context';

// Re-export useTranslations from next-intl with our enhancements
export function useTranslations(namespace?: string) {
  const rawT = useNextIntlTranslations(namespace);
  const { locale, direction } = useLocaleStore();
  // A teacher's title decides what their own screens call things: دروس and حصص for
  // a مدرس, محاضرات for everyone else, كورسات for a مدرب. The swap happens on the
  // rendered string, so one wording lives in the translation files.
  const ownTitleId = useAuthStore((s) => s.user?.title_id ?? null);
  const role = useAuthStore((s) => s.user?.role ?? null);
  // Inside a course the owner's title wins, whoever is looking; with no owner in
  // context a teacher reads their own title and everyone else reads the canonical
  // wording (a shared list of several courses has no single owner to follow).
  const ownerTitleId = useVocabularyTitle();
  const titleId = ownerTitleId !== undefined ? ownerTitleId : (role === 'teacher' ? ownTitleId : null);
  
  // Wrap the translation function to handle missing keys gracefully
  // In development: log a warning for missing keys
  // In production: return a fallback string instead of raw key paths
  //
  // CRITICAL: useCallback ensures `t` has a stable reference across renders.
  // Without this, any component that depends on `t` (e.g., in useCallback/useEffect)
  // would re-create its callback on every render, causing infinite loops
  // (e.g., the notes-tab fetchAllNotes infinite refresh bug).
  const t = useCallback((key: string, params?: Record<string, string | number | Date>): string => {
    const result = rawT(key, params);
    
    // next-intl returns the key path itself when a translation is missing
    // e.g., t('nonexistent.key') returns 'nonexistent.key'
    // We detect this by checking if the result equals the full key path
    const fullKey = namespace ? `${namespace}.${key}` : key;
    
    if (result === fullKey || result === key) {
      // Missing translation key detected
      if (process.env.NODE_ENV === 'development') {
        console.warn(`[i18n] Missing translation key: "${fullKey}" (locale: ${locale})`);
      }
      // Return empty string in production to avoid showing raw keys to users
      // This is better than showing "auth.auth.restorePassword" which confuses users
      return '';
    }

    if (locale === 'ar' && titleId) {
      return applyVocabulary(result, vocabularyForTitle(titleId, 'ar'));
    }
    return result;
  }, [rawT, namespace, locale, titleId]);
  
  return {
    t,
    locale,
    direction,
    isRTL: direction === 'rtl',
    isLTR: direction === 'ltr',
  };
}

// Hook for just getting direction info without translations
export function useDirection() {
  const { direction, locale, isRTL } = useLocaleStore();
  return { direction, locale, isRTL, isLTR: !isRTL };
}
