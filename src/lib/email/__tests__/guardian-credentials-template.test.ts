import { describe, expect, test } from 'bun:test';
import { guardianCredentialsEmail } from '@/lib/email/guardian-credentials-email';

/**
 * The guardian email carries the platform mark in its header, on a public
 * https path a mail client can load without a session — the same asset the
 * receipt emails use. Before this the header was a CSS-drawn letter, so the
 * platform image was missing from the one email a guardian ever receives.
 */
describe('guardian credentials email — header', () => {
  const mail = guardianCredentialsEmail({ code: 'P-000001', password: 'secret-pass', studentName: 'طالب تجريبي' });

  test('the header carries the hosted platform mark with alt text', () => {
    expect(mail.html).toContain('src="https://attendo-lms.vercel.app/icon-192x192.png"');
    expect(mail.html).toContain('alt="AttenDo"');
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
