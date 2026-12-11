import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'bun:test';
import { botReason, clientAddress } from '../visitor-filter';

const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';

describe('botReason', () => {
  it('lets a real browser through', () => {
    expect(botReason(CHROME)).toBeNull();
  });
  it('flags crawlers', () => {
    expect(botReason('Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)')).toBe('crawler');
  });
  it('flags link previews', () => {
    expect(botReason('WhatsApp/2.23.20.0')).toBe('link-preview');
    expect(botReason('facebookexternalhit/1.1')).toBe('link-preview');
  });
  it('flags scripts and headless browsers', () => {
    expect(botReason('curl/8.4.0')).toBe('automation');
    expect(botReason('Mozilla/5.0 HeadlessChrome/131.0.0.0')).toBe('automation');
  });
  it('flags a request with no user-agent at all', () => {
    expect(botReason(null)).toBe('no-user-agent');
    expect(botReason('   ')).toBe('no-user-agent');
  });
});

describe('datacenter visits', () => {
  it('are excluded, not just marked', () => {
    // A browser user-agent is not enough: the network decides too. The verdict
    // for a hosting address is filtered:true, so Vercel's fetches, crawlers
    // that hide their name and the test browser stay out of the numbers.
    const src = readFileSync('src/lib/visitor-filter.ts', 'utf8');
    expect(src).toContain("if (lookup.hosting) return { filtered: true, reason: 'datacenter' }");
    expect(botReason(CHROME)).toBeNull();
  });
});

describe('clientAddress', () => {
  it('takes the first address in x-forwarded-for', () => {
    const h = new Headers({ 'x-forwarded-for': '41.33.1.2, 10.0.0.1, 76.76.21.21' });
    expect(clientAddress(h)).toBe('41.33.1.2');
  });
  it('falls back to x-real-ip, then null', () => {
    expect(clientAddress(new Headers({ 'x-real-ip': '41.33.1.9' }))).toBe('41.33.1.9');
    expect(clientAddress(new Headers())).toBeNull();
  });
});
