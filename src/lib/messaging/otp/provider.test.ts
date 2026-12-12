import { describe, expect, test } from 'bun:test';
import { OtpProviderRegistry, type OtpProvider } from './provider';
// Importing the adapter is what registers it — same as the routes do.
import '../authevo/adapter';

const fake = (id: string, generatesCode: boolean): OtpProvider => ({
  providerId: id,
  generatesCode,
  send: async () => ({ ok: true, messageId: 'x', channel: id, expiresIn: 600, cooldownSeconds: 30 }),
});

describe('OtpProviderRegistry', () => {
  test('a registered provider is found by its id', () => {
    OtpProviderRegistry.register(fake('test-a', true));
    expect(OtpProviderRegistry.get('test-a')?.providerId).toBe('test-a');
  });

  test('an unknown channel resolves to nothing, so the route keeps its local path', () => {
    expect(OtpProviderRegistry.get('nobody-here')).toBeNull();
  });

  test('the provider says whether it owns the code', () => {
    OtpProviderRegistry.register(fake('test-text', false));
    expect(OtpProviderRegistry.get('test-text')?.generatesCode).toBe(false);
    expect(OtpProviderRegistry.get('authevo')?.generatesCode).toBe(true);
  });

  test('authevo is registered by importing its adapter', () => {
    expect(OtpProviderRegistry.list().map((p) => p.providerId)).toContain('authevo');
  });
});
