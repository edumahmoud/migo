import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';

/**
 * /download moved to its own site. The redirect has to stay permanent and has
 * to leave the rest of the public pages alone: /privacy, /terms and /refund are
 * still served by this app.
 */
const CONFIG = readFileSync('next.config.ts', 'utf8');

describe('/download redirect', () => {
  it('sends /download to the app download site permanently', () => {
    expect(CONFIG).toContain("source: '/download',");
    expect(CONFIG).toContain("destination: 'https://attendo-app-download.vercel.app',");
    expect(CONFIG).toContain('permanent: true');
  });

  it('does not redirect the APK route or the legal pages', () => {
    for (const path of ['/download/apk', '/privacy', '/terms', '/refund']) {
      expect(CONFIG).not.toContain(`source: '${path}',`);
    }
  });
});
