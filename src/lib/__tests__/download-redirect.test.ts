import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'fs';

/**
 * /download used to send people to the separate download site, which is on the paused account
 * and answers 402. It now goes through this app's own tracked route, so the download works from
 * the live host and nothing depends on the old project. The rest of the public pages are still
 * served here.
 */
const CONFIG = readFileSync('next.config.ts', 'utf8');

describe('/download redirect', () => {
  it('sends /download to the app\'s own tracked APK route', () => {
    expect(CONFIG).toContain("source: '/download',");
    expect(CONFIG).toContain("destination: '/download/apk?src=site',");
    // Not permanent: a temporary redirect keeps the ability to repoint it later without
    // browsers holding the old destination for good.
    expect(CONFIG).toContain('permanent: false');
  });

  it('does not send anyone to the paused download site', () => {
    expect(CONFIG).not.toContain('attendo-app-download.vercel.app');
  });

  it('does not redirect the APK route or the legal pages', () => {
    for (const path of ['/download/apk', '/privacy', '/terms', '/refund']) {
      expect(CONFIG).not.toContain(`source: '${path}',`);
    }
  });
});
