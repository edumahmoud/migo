/**
 * Helpers for replacing "one query per row" loops with a single batched query.
 * PostgREST caps a response at 1000 rows by default, so a batched query that can
 * return many rows is read page by page.
 */
export async function fetchAllPages<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
  pageSize = 1000,
  maxPages = 50,
): Promise<T[]> {
  const out: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const { data } = await build(page * pageSize, page * pageSize + pageSize - 1);
    const rows = data || [];
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

/** Split a list in chunks so a long .in(...) list does not blow the URL length limit. */
export function chunk<T>(items: T[], size = 150): T[][] {
  const res: T[][] = [];
  for (let i = 0; i < items.length; i += size) res.push(items.slice(i, i + size));
  return res;
}
