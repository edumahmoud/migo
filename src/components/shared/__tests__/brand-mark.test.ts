// =====================================================
// The brand mark — one source, never a broken image
// =====================================================
// `institution_settings.logo_url` is a legacy *public* storage URL. The
// `user-files` bucket is private, so that URL answers 403 and every screen
// that rendered it raw showed a broken-image icon (login, teacher/student
// header, sidebar, splash). `InstitutionLogo` rewrites it through
// `fileServeUrl`, and that URL is the ONLY source: no cached copy, no bundled
// icon, and nothing at all when it is missing or broken.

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

  test('the mark has one source and no substitute image', () => {
    for (const file of ['src/components/shared/institution-logo.tsx', 'src/components/shared/brand-logo.tsx']) {
      const source = readFileSync(file, 'utf8');
      expect(source).toContain('fileServeUrl(');
      expect(source).toContain('onError={() => setFailed(true)}');
      // No cached copy and no bundled icon standing in for the real logo.
      expect(source).not.toContain('attendo-institution-logo');
      expect(source).not.toContain('/api/icon/192');
      expect(source).not.toContain('GraduationCap');
    }
  });
});
