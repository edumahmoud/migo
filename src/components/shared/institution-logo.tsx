'use client';

/**
 * InstitutionLogo — the one place the brand mark is drawn.
 *
 * The stored logo URL in `institution_settings` is a legacy public storage URL
 * (`/storage/v1/object/public/user-files/...`). The `user-files` bucket is
 * private now, so that URL answers 400/403 and every screen that used it raw
 * showed a broken-image icon (login, teacher header, student header, sidebar,
 * splash). `fileServeUrl` rewrites it to the authorised serving route; when the
 * image still fails — no logo saved, or the file is gone — we draw the bundled
 * AttenDo icon instead of an empty box, so the mark is never missing.
 *
 * Use this anywhere the institution mark is shown. Do not render
 * `institution.logo_url` directly.
 */

import { useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { useInstitutionStore } from '@/stores/institution-store';
import { fileServeUrl } from '@/lib/serve-url';

/** The icon that ships in the build, used when there is no usable logo. */
export const DEFAULT_BRAND_ICON = '/api/icon/192';

export interface InstitutionLogoProps {
  /** Tailwind size classes for the box, e.g. `h-8 w-8 rounded-xl`. */
  boxClassName: string;
  /** Classes for the fallback icon inside the box. */
  iconClassName?: string;
  /** Extra classes on the image itself. */
  imgClassName?: string;
  alt?: string;
}

export function InstitutionLogo({
  boxClassName,
  iconClassName = 'h-4 w-4',
  imgClassName = 'h-full w-full object-cover',
  alt,
}: InstitutionLogoProps) {
  const institution = useInstitutionStore((s) => s.institution);
  const storedUrl = institution?.logo_url ?? null;
  const resolved = fileServeUrl(storedUrl);
  const [failed, setFailed] = useState(false);

  // A new logo saved by the admin must get a fresh chance to load.
  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  if (resolved && !failed) {
    return (
      <img
        src={resolved}
        alt={alt ?? institution?.name ?? 'AttenDo'}
        onError={() => setFailed(true)}
        className={`${boxClassName} ${imgClassName} shrink-0`}
      />
    );
  }

  return (
    <div className={`${boxClassName} flex shrink-0 items-center justify-center overflow-hidden bg-primary`}>
      <img
        src={DEFAULT_BRAND_ICON}
        alt={alt ?? institution?.name ?? 'AttenDo'}
        onError={(event) => {
          // The bundled icon should always load; if it does not, keep the
          // box filled with the icon glyph rather than a broken image.
          (event.currentTarget as HTMLImageElement).style.display = 'none';
        }}
        className="h-full w-full object-cover"
      />
      <GraduationCap className={`hidden ${iconClassName}`} />
    </div>
  );
}
