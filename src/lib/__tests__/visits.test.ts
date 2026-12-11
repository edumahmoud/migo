import { describe, expect, it } from 'bun:test';
import {
  UNKNOWN_PLACE,
  cairoDayStart,
  hourBucket,
  normalizePlace,
  normalizePlatform,
  normalizeSite,
  sanitizePath,
  visitDedupeSource,
} from '../visits';
import { visitDedupeHash } from '../visits-server';

describe('normalizePlatform', () => {
  it('accepts the two platforms we count', () => {
    expect(normalizePlatform('web')).toBe('web');
    expect(normalizePlatform(' APP ')).toBe('app');
  });
  it('refuses anything else instead of guessing', () => {
    expect(normalizePlatform('ios')).toBeNull();
    expect(normalizePlatform(42)).toBeNull();
  });
});

describe('sanitizePath', () => {
  it('keeps a path and drops the query and hash', () => {
    expect(sanitizePath('/courses?tab=2')).toBe('/courses');
    expect(sanitizePath('/teacher/abc#top')).toBe('/teacher/abc');
  });
  it('refuses what is not a path on this site', () => {
    expect(sanitizePath('https://evil.example/x')).toBeNull();
    expect(sanitizePath('javascript:alert(1)')).toBeNull();
    expect(sanitizePath('/' + 'a'.repeat(300))).toBeNull();
    expect(sanitizePath('')).toBeNull();
    expect(sanitizePath(null)).toBeNull();
  });
});

describe('normalizePlace', () => {
  it('decodes the geo header and trims it', () => {
    expect(normalizePlace('Cairo')).toBe('Cairo');
    expect(normalizePlace('%D8%A7%D9%84%D9%82%D8%A7%D9%87%D8%B1%D8%A9')).toBe('القاهرة');
  });
  it('falls back to the unknown label, never to an empty value', () => {
    expect(normalizePlace(null)).toBe(UNKNOWN_PLACE);
    expect(normalizePlace('   ')).toBe(UNKNOWN_PLACE);
  });
});

describe('visit dedupe', () => {
  const at = new Date('2026-12-10T19:41:00Z');
  it('is one key per visitor, path, platform and hour', () => {
    const a = visitDedupeSource({ platform: 'web', path: '/', visitorHash: 'h1', at });
    const b = visitDedupeSource({ platform: 'web', path: '/', visitorHash: 'h1', at: new Date('2026-12-10T19:59:00Z') });
    const c = visitDedupeSource({ platform: 'web', path: '/', visitorHash: 'h1', at: new Date('2026-12-10T20:01:00Z') });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(hourBucket(at)).toBe('2026-12-10T19');
  });
  it('separates the same visitor on two paths and two platforms', () => {
    const base = { visitorHash: 'h1', at };
    expect(visitDedupeSource({ ...base, platform: 'web', path: '/' }))
      .not.toBe(visitDedupeSource({ ...base, platform: 'web', path: '/courses' }));
    expect(visitDedupeSource({ ...base, platform: 'web', path: '/' }))
      .not.toBe(visitDedupeSource({ ...base, platform: 'app', path: '/' }));
  });
  it('stores only a hash, never the source with its identifiers', () => {
    const source = visitDedupeSource({ platform: 'web', path: '/courses', visitorHash: 'h1', at });
    const hash = visitDedupeHash(source);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain('/courses');
    expect(hash).not.toContain('h1');
  });
});

describe('cairoDayStart', () => {
  it('is midnight in Cairo, not in UTC', () => {
    // 2026-12-10 22:30 in Cairo is 2026-12-10T20:30Z.
    const start = cairoDayStart(new Date('2026-12-10T20:30:00Z'));
    expect(start.toISOString()).toBe('2026-12-09T22:00:00.000Z');
  });
  it('handles a moment just after Cairo midnight', () => {
    const start = cairoDayStart(new Date('2026-12-10T22:05:00Z'));
    expect(start.toISOString()).toBe('2026-12-10T22:00:00.000Z');
  });
});

describe('normalizeSite', () => {
  it('accepts the two sites we count', () => {
    expect(normalizeSite('main')).toBe('main');
    expect(normalizeSite(' DOWNLOAD ')).toBe('download');
  });
  it('refuses anything else so the caller can default to main', () => {
    expect(normalizeSite('blog')).toBeNull();
    expect(normalizeSite(undefined)).toBeNull();
  });
});

describe('visitDedupeSource with a site', () => {
  const at = new Date('2026-12-10T20:30:00Z');
  const base = { platform: 'web' as const, path: '/', visitorHash: 'h1', at };

  it('treats the same path on the two sites as two visits', () => {
    expect(visitDedupeSource({ ...base, site: 'main' })).not.toBe(
      visitDedupeSource({ ...base, site: 'download' }),
    );
  });
  it('defaults to main when the caller sends no site', () => {
    expect(visitDedupeSource(base)).toBe(visitDedupeSource({ ...base, site: 'main' }));
  });
});
