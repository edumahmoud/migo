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
import { useInstitutionStore } from '@/stores/institution-store';
import { fileServeUrl } from '@/lib/serve-url';

export interface InstitutionLogoProps {
  /** Tailwind size classes for the box, e.g. `h-8 w-8 rounded-xl`. */
  boxClassName: string;
  /** Kept for callers that still pass it; the mark no longer draws a glyph. */
  iconClassName?: string;
  /** Extra classes on the image itself. */
  imgClassName?: string;
  alt?: string;
}

/**
 * The mark comes from one place only: `institution_settings.logo_url`.
 *
 * No cached copy, no bundled icon, no substitute image. When the institution
 * has no logo, or the stored file no longer loads, this renders nothing at
 * all and the institution's name stands alone — never a broken image and
 * never someone else's logo.
 */
export function InstitutionLogo({
  boxClassName,
  imgClassName = 'h-full w-full object-cover',
  alt,
}: InstitutionLogoProps) {
  const institution = useInstitutionStore((s) => s.institution);
  const resolved = fileServeUrl(institution?.logo_url ?? null);
  const [failed, setFailed] = useState(false);

  // A new logo saved by the admin must get a fresh chance to load.
  useEffect(() => {
    setFailed(false);
  }, [resolved]);

  if (!resolved || failed) return null;

  return (
    <img
      src={resolved}
      alt={alt ?? institution?.name ?? ''}
      onError={() => setFailed(true)}
      className={`${boxClassName} ${imgClassName} shrink-0`}
    />
  );
}
