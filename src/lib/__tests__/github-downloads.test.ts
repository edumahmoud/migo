import { describe, expect, it } from 'bun:test';
import { summarizeReleases } from '../github-downloads';

describe('summarizeReleases', () => {
  it('sums the APK of every published release', () => {
    const stats = summarizeReleases([
      { tag_name: 'v1.4.0', published_at: '2026-12-01T10:00:00Z', assets: [{ name: 'AttenDo.apk', download_count: 30 }, { name: 'version.json', download_count: 900 }] },
      { tag_name: 'v1.3.0', published_at: '2026-11-01T10:00:00Z', assets: [{ name: 'AttenDo.apk', download_count: 5 }] },
    ]);
    expect(stats.total).toBe(35);
    expect(stats.latest_version).toBe('v1.4.0');
    expect(stats.latest_downloads).toBe(30);
  });

  it('does not count version.json, which the app fetches to check for updates', () => {
    const stats = summarizeReleases([
      { tag_name: 'v1.4.0', assets: [{ name: 'version.json', download_count: 143 }, { name: 'AttenDo.apk', download_count: 10 }] },
    ]);
    expect(stats.total).toBe(10);
  });

  it('ignores drafts and prereleases', () => {
    const stats = summarizeReleases([
      { tag_name: 'v2.0.0-rc1', prerelease: true, assets: [{ name: 'AttenDo.apk', download_count: 99 }] },
      { tag_name: 'v1.5.0', draft: true, assets: [{ name: 'AttenDo.apk', download_count: 7 }] },
      { tag_name: 'v1.4.0', published_at: '2026-12-01T10:00:00Z', assets: [{ name: 'AttenDo.apk', download_count: 3 }] },
    ]);
    expect(stats.total).toBe(3);
    expect(stats.latest_version).toBe('v1.4.0');
  });

  it('reports zeros, not a crash, when there are no releases yet', () => {
    const stats = summarizeReleases([]);
    expect(stats).toMatchObject({ total: 0, latest_version: null, latest_downloads: 0 });
  });
});
