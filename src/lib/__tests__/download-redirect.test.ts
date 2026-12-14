import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';

/**
 * /download sends people to the download landing page, which now lives on
 * attendo-app-download-zeta.vercel.app after the move off the paused account.
 *
 * The APK file is still served by this app, but on its own tracked route
 * (/download/apk), which logs the visit and then redirects to the release asset.
 * The installed app pings that route as its download beacon and the landing page's
 * button calls it, so /download must never be the path that returns the file.
 */
const CONFIG = readFileSync('next.config.ts', 'utf8');

describe('/download redirect', () => {
  it('sends /download to the download landing page', () => {
    expect(CONFIG).toContain("source: '/download',");
    expect(CONFIG).toContain("destination: 'https://attendo-app-download-zeta.vercel.app',");
    // Not permanent: a temporary redirect keeps the ability to repoint it later without
    // browsers holding the old destination for good.
    expect(CONFIG).toContain('permanent: false');
  });

  it('does not send anyone to the paused download site', () => {
    expect(CONFIG).not.toContain('attendo-app-download.vercel.app');
  });

  it('keeps the APK file on its own route, and the legal pages unredirected', () => {
    for (const path of ['/download/apk', '/privacy', '/terms', '/refund']) {
      expect(CONFIG).not.toContain(`source: '${path}',`);
    }
  });
});
