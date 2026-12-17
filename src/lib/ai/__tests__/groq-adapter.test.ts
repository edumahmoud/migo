import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { GroqProvider } from '@/lib/ai/providers/groq';
import { configuredChain, providerChainStatus } from '@/lib/ai/provider-manager';

const realFetch = globalThis.fetch;
const savedKey = process.env.GROQ_API_KEY;

type Call = { url: string; body: any; headers: Record<string, string> };

function mockFetch(handler: (call: Call) => { status: number; json?: unknown; text?: string }) {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const call = { url: String(url), body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> };
    calls.push(call);
    const r = handler(call);
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => r.json ?? {},
      text: async () => r.text ?? JSON.stringify(r.json ?? {}),
    } as unknown as Response;
  }) as typeof fetch;
  return calls;
}

describe('Groq adapter', () => {
  beforeEach(() => { process.env.GROQ_API_KEY = 'gsk_test_key'; });
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (savedKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = savedKey;
  });

  test('returns the model text from an OpenAI-shaped response', async () => {
    const calls = mockFetch(() => ({
      status: 200,
      json: { choices: [{ message: { role: 'assistant', content: '{"questions":[]}' } }] },
    }));
    const provider = new GroqProvider();
    const text = await provider.chat('system', 'user');
    expect(text).toBe('{"questions":[]}');
    expect(calls[0].url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(calls[0].body.model).toBe('openai/gpt-oss-120b');
    expect(calls[0].body.messages[0]).toEqual({ role: 'system', content: 'system' });
    expect(calls[0].headers.Authorization).toBe('Bearer gsk_test_key');
  });

  test('a 429 on the first model falls through to the next model', async () => {
    const calls = mockFetch((call) =>
      call.body.model === 'openai/gpt-oss-120b'
        ? { status: 429, text: 'rate limited' }
        : { status: 200, json: { choices: [{ message: { content: 'from-second-model' } }] } },
    );
    const provider = new GroqProvider();
    const text = await provider.chat('system', 'user');
    expect(text).toBe('from-second-model');
    expect(calls.map((c) => c.body.model)).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b']);
  });

  test('an auth error is classified, not retried across models forever', async () => {
    mockFetch(() => ({ status: 401, text: 'bad key' }));
    const provider = new GroqProvider();
    await expect(provider.chat('system', 'user')).rejects.toThrow();
  });

  test('the model list matches what this Groq account can actually call', async () => {
    // Regression: the first draft used llama-3.3-70b-versatile, which the live
    // key answers with model_not_found.
    const calls = mockFetch(() => ({ status: 200, json: { choices: [{ message: { content: 'ok' } }] } }));
    const provider = new GroqProvider();
    await provider.chat('s', 'u');
    const tried = calls.map((c) => c.body.model);
    expect(tried).not.toContain('llama-3.3-70b-versatile');
    expect(tried[0]).toBe('openai/gpt-oss-120b');
  });

  test('an empty response is an error, not an empty quiz', async () => {
    mockFetch(() => ({ status: 200, json: { choices: [{ message: { content: '   ' } }] } }));
    const provider = new GroqProvider();
    await expect(provider.chat('system', 'user')).rejects.toThrow();
  });

  test('without a key the provider is not configured and health says so', async () => {
    delete process.env.GROQ_API_KEY;
    const provider = new GroqProvider();
    expect(provider.isConfigured()).toBe(false);
    const health = await provider.checkHealth();
    expect(health.status).toBe('not_configured');
    await expect(provider.chat('s', 'u')).rejects.toThrow();
  });

  test('groq joins the chain only when its key is present', () => {
    const provider = (id: string, configured: boolean) => ({
      id: id as never,
      name: id,
      isConfigured: () => configured,
      chat: async () => '',
      checkHealth: async () => ({}) as never,
      getHealthyKeyCount: () => 1,
    });
    expect(configuredChain([provider('gemini', true), provider('groq', true)]).map((p) => p.id)).toEqual(['gemini', 'groq']);
    expect(configuredChain([provider('gemini', true), provider('groq', false)]).map((p) => p.id)).toEqual(['gemini']);
  });

  test('the live chain names groq as skipped while its key is unset', () => {
    delete process.env.GROQ_API_KEY;
    const status = providerChainStatus();
    expect(status.skipped).toContain('groq');
  });
});
