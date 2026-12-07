import { describe, expect, it } from 'bun:test';
import { configuredWebhookUrl, defaultGatewayBlocker, requiresWebhook } from '../webhook-requirement';

describe('webhook-requirement', () => {
  it('marks kashier as webhook-only and paymob as not', () => {
    expect(requiresWebhook('kashier')).toBe(true);
    expect(requiresWebhook('paymob')).toBe(false);
  });

  it('reads a configured webhook url and ignores blanks', () => {
    expect(configuredWebhookUrl({ serverWebhook: 'https://x/api/payment/webhook?provider=kashier' })).toBe('https://x/api/payment/webhook?provider=kashier');
    expect(configuredWebhookUrl({ serverWebhook: '   ' })).toBeNull();
    expect(configuredWebhookUrl({})).toBeNull();
    expect(configuredWebhookUrl(null)).toBeNull();
  });

  it('blocks a webhook-only gateway with no webhook url', () => {
    expect(defaultGatewayBlocker('kashier', {})).toContain('webhook');
    expect(defaultGatewayBlocker('kashier', { serverWebhook: 'https://x/hook' })).toBeNull();
  });

  it('never blocks a provider that can confirm without a webhook', () => {
    expect(defaultGatewayBlocker('paymob', {})).toBeNull();
  });
});
