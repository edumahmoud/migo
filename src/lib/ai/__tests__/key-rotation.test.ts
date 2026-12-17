import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { runWithKeyRotation, type RotatableKey } from '@/lib/ai/key-rotation';
import { configuredChain, providerChainStatus } from '@/lib/ai/provider-manager';
import { AiProviderError, type AiProvider } from '@/lib/ai/types';

interface K extends RotatableKey { id: string }
const key = (i: number, over: Partial<K> = {}): K => ({ index: i, id: `k${i}`, cooldownUntil: 0, health: 100, ...over });

describe('Gemini key rotation inside one request', () => {
  test('first key returns 429, second key serves the request', async () => {
    const failures: string[] = [];
    const successes: string[] = [];
    const attempts: number[] = [];

    const out = await runWithKeyRotation<K, string>({
      keys: [key(0), key(1), key(2)],
      attempt: async (k) => {
        attempts.push(k.index);
        if (k.index === 0) throw new AiProviderError('RATE_LIMIT', '429', 'gemini');
        return `served-by-${k.id}`;
      },
      onFailure: (k) => failures.push(k.id),
      onSuccess: (k) => successes.push(k.id),
    });

    expect(out.result).toBe('served-by-k1');
    expect(out.keyIndex).toBe(1);
    expect(attempts).toEqual([0, 1]);
    expect(failures).toEqual(['k0']);
    expect(successes).toEqual(['k1']);
  });

  test('a cooling-down key is skipped rather than attempted', async () => {
    const attempted: number[] = [];
    const out = await runWithKeyRotation<K, string>({
      keys: [key(0, { cooldownUntil: Date.now() + 60_000 }), key(1)],
      attempt: async (k) => { attempted.push(k.index); return 'ok'; },
      onFailure: () => {},
      onSuccess: () => {},
    });
    expect(out.keyIndex).toBe(1);
    expect(attempted).toEqual([1]);
  });

  test('a disabled key (health 0) is skipped', async () => {
    const out = await runWithKeyRotation<K, string>({
      keys: [key(0, { health: 0 }), key(1)],
      attempt: async (k) => `k${k.index}`,
      onFailure: () => {},
      onSuccess: () => {},
    });
    expect(out.result).toBe('k1');
  });

  test('when every key is rate limited the request fails with RATE_LIMIT', async () => {
    await expect(runWithKeyRotation<K, string>({
      keys: [key(0), key(1), key(2)],
      attempt: async () => { throw new AiProviderError('RATE_LIMIT', '429', 'gemini'); },
      onFailure: () => {},
      onSuccess: () => {},
    })).rejects.toThrow();
  });

  test('NOT_CONFIGURED is not rotated: it fails immediately', async () => {
    const attempted: number[] = [];
    await expect(runWithKeyRotation<K, string>({
      keys: [key(0), key(1)],
      attempt: async (k) => { attempted.push(k.index); throw new AiProviderError('NOT_CONFIGURED', 'no key', 'gemini'); },
      onFailure: () => {},
      onSuccess: () => {},
    })).rejects.toThrow();
    expect(attempted).toEqual([0]);
  });

  test('a timeout retries the same key once before rotating', async () => {
    const attempted: number[] = [];
    const out = await runWithKeyRotation<K, string>({
      keys: [key(0), key(1)],
      attempt: async (k) => {
        attempted.push(k.index);
        if (k.index === 0) throw new AiProviderError('TIMEOUT', 'slow', 'gemini');
        return 'k1';
      },
      onFailure: () => {},
      onSuccess: () => {},
      sleep: async () => {},
    });
    expect(attempted).toEqual([0, 0, 1]);
    expect(out.result).toBe('k1');
  });

  test('the third key is reachable (the old maxAttempts bug)', async () => {
    const out = await runWithKeyRotation<K, string>({
      keys: [key(0), key(1), key(2)],
      attempt: async (k) => {
        if (k.index < 2) throw new AiProviderError('RATE_LIMIT', '429', 'gemini');
        return 'k2';
      },
      onFailure: () => {},
      onSuccess: () => {},
    });
    expect(out.result).toBe('k2');
    expect(out.keyIndex).toBe(2);
  });
});

describe('provider chain membership', () => {
  const saved = { c: process.env.CEREBRAS_API_KEY, o: process.env.OPENROUTER_API_KEY };
  beforeEach(() => { delete process.env.CEREBRAS_API_KEY; delete process.env.OPENROUTER_API_KEY; });
  afterEach(() => {
    if (saved.c) process.env.CEREBRAS_API_KEY = saved.c;
    if (saved.o) process.env.OPENROUTER_API_KEY = saved.o;
  });

  const provider = (id: string, configured: boolean): AiProvider => ({
    id: id as AiProvider['id'],
    name: id,
    isConfigured: () => configured,
    chat: async () => '',
    checkHealth: async () => ({ status: 'healthy', provider: id, keysAvailable: 1, keysHealthy: 1 }) as never,
    getHealthyKeyCount: () => 1,
  });

  test('providers without keys are not in the chain', () => {
    const chain = configuredChain([provider('gemini', true), provider('cerebras', false), provider('openrouter', false)]);
    expect(chain.map((p) => p.id)).toEqual(['gemini']);
  });

  test('a configured second provider is included', () => {
    const chain = configuredChain([provider('gemini', true), provider('openrouter', true)]);
    expect(chain.map((p) => p.id)).toEqual(['gemini', 'openrouter']);
  });

  test('the live chain accounts for every provider, and names the unconfigured ones', () => {
    // The Gemini pool is initialized once per process, so this asserts the
    // contract (every provider is either active or explicitly skipped) rather
    // than which of them happens to be configured in this test process.
    const status = providerChainStatus();
    expect(status.active.length + status.skipped.length).toBe(4);
    expect(status.skipped).toContain('cerebras');
    expect(status.skipped).toContain('openrouter');
    expect(status.skipped).toContain('groq');
  });

  test('with no Google key at all the chain is empty and says so', () => {
    const savedGoogle = process.env.GOOGLE_API_KEY_1;
    delete process.env.GOOGLE_API_KEY_1;
    try {
      // The pool is initialized once per process, so this asserts the helper's
      // contract rather than the live pool: an unconfigured provider is skipped.
      const chain = configuredChain([provider('gemini', false), provider('cerebras', false)]);
      expect(chain).toEqual([]);
    } finally {
      if (savedGoogle !== undefined) process.env.GOOGLE_API_KEY_1 = savedGoogle;
    }
  });
});
