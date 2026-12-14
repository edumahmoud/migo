import { describe, expect, it } from 'bun:test';
import { isCountedApkDownload } from '../download-track';

/**
 * What the APK download number counts. The rows below are the real shapes in download_events:
 * a click from the site on an Android phone, the app's own update beacon, and clicks from browsers
 * that cannot install an APK at all (desktop and iOS) — which is how our own testing looks.
 */
describe('isCountedApkDownload', () => {
  it('counts a click from the site on Android', () => {
    expect(isCountedApkDownload({ source: 'site', os: 'Android' })).toBe(true);
  });

  it('does not count the in-app update beacon', () => {
    expect(isCountedApkDownload({ source: 'app', os: 'Android' })).toBe(false);
  });

  it('does not count a browser that cannot install an APK', () => {
    expect(isCountedApkDownload({ source: 'site', os: 'Windows' })).toBe(false);
    expect(isCountedApkDownload({ source: 'site', os: 'macOS' })).toBe(false);
    expect(isCountedApkDownload({ source: 'site', os: 'iOS' })).toBe(false);
  });

  it('does not count a row with no source or no os', () => {
    expect(isCountedApkDownload({ source: null, os: 'Android' })).toBe(false);
    expect(isCountedApkDownload({ source: 'site', os: null })).toBe(false);
  });
});
