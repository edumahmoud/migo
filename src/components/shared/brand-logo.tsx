'use client';

/**
 * BrandLogo — the institution mark on landing, splash and error screens.
 *
 * One source only: `institution_settings.logo_url`, resolved through
 * `fileServeUrl` because the stored URL points at the now-private
 * `user-files` bucket. There is no cached copy and no bundled stand-in:
 * with no logo saved, or a stored file that no longer loads, this draws
 * nothing and the screen keeps its text.
 */

import { useEffect, useState } from 'react';
import { useInstitutionStore } from '@/stores/institution-store';
import { useTranslations } from '@/i18n/use-translations';
import { fileServeUrl } from '@/lib/serve-url';

export function BrandLogo({
  size = 'md',
  withShadow = true,
  className = '',
}: {
  size?: 'sm' | 'md' | 'lg' | 'xl';
  withShadow?: boolean;
  className?: string;
}) {
  const { t } = useTranslations();
  // One source only: the logo saved in institution_settings. No cached copy
  // and no bundled icon — nothing to show means nothing is drawn.
  const storeLogo = useInstitutionStore((s) => s.institution?.logo_url);
  const logoUrl = fileServeUrl(storeLogo ?? null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [logoUrl]);

  const sizeMap = {
    sm: { box: 'w-10 h-10 rounded-xl' },
    md: { box: 'w-12 h-12 rounded-xl' },
    lg: { box: 'w-16 h-16 rounded-2xl' },
    xl: { box: 'w-20 h-20 rounded-2xl' },
  } as const;
  const dims = sizeMap[size];
  const shadowClass = withShadow ? 'shadow-lg shadow-sky-500/30' : '';

  if (!logoUrl || failed) return null;

  return (
    <div
      className={`${dims.box} ${shadowClass} overflow-hidden flex items-center justify-center shrink-0 bg-transparent ${className}`}
    >
      <img
        src={logoUrl}
        alt={t('brand.logoAlt')}
        className="w-full h-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  );
}
