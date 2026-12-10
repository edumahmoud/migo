// =====================================================
// The brand mark — one source, never a broken image
// =====================================================
// `institution_settings.logo_url` is a legacy *public* storage URL. The
// `user-files` bucket is private, so that URL answers 403 and every screen
// that rendered it raw showed a broken-image icon (login, teacher/student
// header, sidebar, splash). `InstitutionLogo` rewrites it through
// `fileServeUrl` and falls back to the bundled icon when it still fails.

import { describe, test, expect } from 'bun:test';
import { readFileSync } from 'node:fs';

const files = [
  'src/components/shared/app-header.tsx',
  'src/components/shared/app-sidebar.tsx',
  'src/components/auth/login-form.tsx',
  'src/components/auth/register-form.tsx',
  'src/components/auth/forgot-password-form.tsx',
  'src/components/student/kashier-checkout-sheet.tsx',
];

describe('brand mark', () => {
  test('every screen draws it through InstitutionLogo', () => {
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain('InstitutionLogo');
      // The raw stored URL must never reach an <img> — it points at a private bucket.
      expect(source).not.toContain('institution.logo_url');
      expect(source).not.toContain('institution?.logo_url');
    }
  });

  test('the component resolves the stored URL and falls back to the bundled icon', () => {
    const source = readFileSync('src/components/shared/institution-logo.tsx', 'utf8');
    expect(source).toContain('fileServeUrl(storedUrl)');
    expect(source).toContain("DEFAULT_BRAND_ICON = '/api/icon/192'");
    expect(source).toContain('onError={() => setFailed(true)}');
  });
});
