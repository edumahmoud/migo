/**
 * A capped read must never look like a complete month. `pageRows` walks every
 * page PostgREST will give it, and says so when it had to stop at the ceiling.
 */
import { describe, expect, it } from 'bun:test';
import { pageRows, PAGE_SIZE } from '../paging';

/** A fake table of `total` rows that honours the requested range, like PostgREST. */
function table(total: number) {
  let calls = 0;
  const rows = Array.from({ length: total }, (_, i) => ({ id: `r${i}` }));
  const build = async (from: number, to: number) => {
    calls += 1;
    return { data: rows.slice(from, to + 1), error: null };
  };
  return { build, calls: () => calls };
}

describe('pageRows', () => {
  it('reads past the server row cap instead of stopping at the first page', async () => {
    const t = table(PAGE_SIZE + 250);
    const out = await pageRows<{ id: string }>(t.build);
    expect(out.truncated).toBe(false);
    expect(out.rows.length).toBe(PAGE_SIZE + 250);
    expect(t.calls()).toBe(2);
  });

  it('a short first page ends the walk', async () => {
    const t = table(12);
    const out = await pageRows<{ id: string }>(t.build);
    expect(out.rows.length).toBe(12);
    expect(out.truncated).toBe(false);
    expect(t.calls()).toBe(1);
  });

  it('says truncated when it hits the ceiling with rows still coming', async () => {
    const t = table(PAGE_SIZE * 4);
    const out = await pageRows<{ id: string }>(t.build, { maxRows: PAGE_SIZE * 2 });
    expect(out.truncated).toBe(true);
    expect(out.rows.length).toBe(PAGE_SIZE * 2);
  });

  it('surfaces a query error instead of returning a partial month', async () => {
    const failing = async () => ({ data: null, error: { message: 'boom' } });
    await expect(pageRows(failing)).rejects.toThrow('boom');
  });
});
