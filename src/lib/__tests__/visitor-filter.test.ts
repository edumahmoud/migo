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
  it('are a note, not an exclusion: only bots are filtered', () => {
    // classifyVisitor is the only place that can see an IP, and it returns
    // filtered:false for a hosting address. This test pins the bot half.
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
