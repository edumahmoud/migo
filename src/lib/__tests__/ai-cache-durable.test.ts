import { beforeEach, describe, expect, mock, test } from 'bun:test';

/**
 * The durable AI cache, proven without a database.
 *
 * `src/lib/ai/cache.ts` reads and writes `ai_cache` and swallows any error, so
 * before the table existed it silently degraded to the in-process LRU. These
 * tests pin the two things that matter now:
 *   - a cold instance (empty memory) is served from the table, i.e. the cache
 *     crosses instances rather than living in one process,
 *   - a broken or missing table never breaks generation: reads miss, writes fail
 *     quietly, and nothing throws.
 */

type Row = { hash: string; result: string; provider: string; created_at: string; expires_at: string; hit_count: number };

const rows = new Map<string, Row>();
let failMode: 'none' | 'throw' | 'error-object' = 'none';
let writes = 0;

function table(name: string) {
  if (name !== 'ai_cache') throw new Error(`unexpected table ${name}`);
  if (failMode === 'throw') throw new Error('relation "ai_cache" does not exist');

  const chain: Record<string, unknown> = {};
  const self = () => chain;
  chain.select = self;
  chain.eq = (col: string, val: string) => {
    chain.__filter = { col, val };
    return chain;
  };
  chain.gt = (col: string, val: string) => {
    chain.__gt = { col, val };
    return chain;
  };
  chain.delete = self;
  chain.single = async () => {
    if (failMode === 'error-object') return { data: null, error: { message: 'relation does not exist' } };
    const f = chain.__filter as { col: string; val: string } | undefined;
    const gt = chain.__gt as { col: string; val: string } | undefined;
    const row = f ? rows.get(f.val) : undefined;
    // Mirror `gt('expires_at', now)`: an expired row is invisible, as in Postgres.
    if (row && gt?.col === 'expires_at' && !(row.expires_at > gt.val)) {
      return { data: null, error: { message: 'no rows' } };
    }
    return row ? { data: row, error: null } : { data: null, error: { message: 'no rows' } };
  };
  chain.upsert = async (payload: Row) => {
    writes += 1;
    if (failMode === 'error-object') return { error: { message: 'permission denied' } };
    rows.set(payload.hash, { ...payload, hit_count: payload.hit_count ?? 0 });
    return { error: null };
  };
  chain.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve);
  return chain;
}

mock.module('@/lib/supabase-server', () => ({ supabaseServer: { from: (t: string) => table(t) } }));

const { getCache, setCache, clearAllCache } = await import('@/lib/ai/cache');

beforeEach(() => {
  rows.clear();
  clearAllCache(); // simulate a cold instance: nothing in process memory
  failMode = 'none';
  writes = 0;
});

describe('the AI cache survives a cold instance', () => {
  test('a second identical request is served from the table when memory is empty', async () => {
    const hash = 'abc123';
    await setCache(hash, 'generated answer', 'groq');
    // setCache writes to the table fire-and-forget, so let the promise settle.
    await new Promise((r) => setTimeout(r, 5));
    expect(writes).toBe(1);
    expect(rows.has(hash)).toBe(true);

    clearAllCache(); // a different server instance
    const hit = await getCache(hash);
    expect(hit).not.toBeNull();
    expect(hit?.result).toBe('generated answer');
    expect(hit?.provider).toBe('groq');
  });

  test('a hash nobody stored is a miss', async () => {
    expect(await getCache('never-seen')).toBeNull();
  });

  test('an expired row is not served', async () => {
    const hash = 'expired';
    await setCache(hash, 'old', 'groq', -1000);
    clearAllCache();
    expect(await getCache(hash)).toBeNull();
  });
});

describe('a broken cache never breaks generation', () => {
  test('a throwing client is a miss, not an error', async () => {
    failMode = 'throw';
    expect(await getCache('abc')).toBeNull();
  });

  test('an error object from supabase-js is a miss, not an error', async () => {
    failMode = 'error-object';
    expect(await getCache('abc')).toBeNull();
  });

  test('a failed write does not throw out of setCache', async () => {
    failMode = 'error-object';
    await expect(setCache('abc', 'x', 'groq')).resolves.toBeUndefined();
  });
});
