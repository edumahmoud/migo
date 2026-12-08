/**
 * Read every row a filter matches, without trusting PostgREST's row cap.
 *
 * A single `select` stops at the server's max rows and says nothing about it,
 * so a busy month would quietly lose its tail and the totals would look
 * complete while being short. This pages until the query runs dry, and reports
 * `truncated` when it had to stop at the hard ceiling instead.
 */
export const PAGE_SIZE = 1000;
export const MAX_ROWS = 200_000;

export interface PagedRows<T> {
  rows: T[];
  truncated: boolean;
}

export async function pageRows<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  opts: { maxRows?: number } = {}
): Promise<PagedRows<T>> {
  const maxRows = opts.maxRows ?? MAX_ROWS;
  const rows: T[] = [];
  for (let from = 0; from < maxRows; from += PAGE_SIZE) {
    const to = Math.min(from + PAGE_SIZE, maxRows) - 1;
    const { data, error } = await build(from, to);
    if (error) throw new Error(error.message);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE_SIZE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}
