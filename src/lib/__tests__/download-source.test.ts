import { describe, expect, it } from 'bun:test';
import { normalizeDownloadSource } from '../download-track';

describe('normalizeDownloadSource', () => {
  it('accepts the two sources we count', () => {
    expect(normalizeDownloadSource('site')).toBe('site');
    expect(normalizeDownloadSource(' APP ')).toBe('app');
  });
  it('falls back to the site, which is the only public button', () => {
    expect(normalizeDownloadSource('github')).toBe('site');
    expect(normalizeDownloadSource(null)).toBe('site');
  });
});
