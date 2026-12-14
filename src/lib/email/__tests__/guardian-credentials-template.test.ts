import { describe, expect, test } from 'bun:test';
import { guardianCredentialsEmail } from '@/lib/email/guardian-credentials-email';

/**
 * The guardian email carries the platform mark in its header, on a public
 * https path a mail client can load without a session — the same asset the
 * receipt emails use. Before this the header was a CSS-drawn letter, so the
 * platform image was missing from the one email a guardian ever receives.
 */
describe('guardian credentials email — header', () => {
  const LOGO = 'https://storage.test/institution/logo_1797171188846.png';
  const mail = guardianCredentialsEmail({ code: 'P-000001', password: 'secret-pass', studentName: 'طالب تجريبي', logoUrl: LOGO });
  const noLogo = guardianCredentialsEmail({ code: 'P-000001', password: 'secret-pass', studentName: 'طالب تجريبي' });

  test('the header carries the institution logo it is handed, with alt text', () => {
    expect(mail.html).toContain(`src="${LOGO}"`);
    expect(mail.html).toContain('alt="AttenDo"');
  });

  test('no logo means no image at all, never a hardcoded one', () => {
    expect(noLogo.html).not.toContain('<img');
    expect(noLogo.html).not.toContain('icon-192x192');
    expect(noLogo.html).toContain('AttenDo');
  });

  test('the logo URL is absolute https, not a relative path', () => {
    const match = mail.html.match(/src="([^"]+)"/);
    expect(match).not.toBeNull();
    expect(match![1].startsWith('https://')).toBe(true);
  });

  test('no gradient in the header — the identity is solid sky/teal', () => {
    expect(mail.html.toLowerCase()).not.toContain('linear-gradient');
  });

  test('the credentials themselves are still in the body and the plain text twin', () => {
    expect(mail.html).toContain('P-000001');
    expect(mail.text).toContain('P-000001');
    expect(mail.text).toContain('secret-pass');
  });
});
