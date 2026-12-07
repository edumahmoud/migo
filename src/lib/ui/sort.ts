/**
 * Sorting for the dashboard tables.
 *
 * Every table sorts on the values it already has in memory — nothing here talks
 * to a server, so totals, cards and exports above a table never move when the
 * table is re-ordered.
 *
 * Rules:
 *  - empty values (null, undefined, '') always sink to the bottom, in both
 *    directions: a row with no date is not "the newest" just because the table
 *    is descending.
 *  - strings compare with the Arabic locale, numbers numerically, dates by
 *    time value.
 *  - the sort is stable, so equal rows keep the order the server sent.
 */

export type SortDir = 'asc' | 'desc';
export type SortValue = string | number | boolean | Date | null | undefined;

/** '' and null are "no value"; 0 and false are real values. */
function isEmpty(v: SortValue): boolean {
  return v === null || v === undefined || v === '';
}

/** Compare two cell values, empty last. */
export function compareValues(a: SortValue, b: SortValue): number {
  const ae = isEmpty(a);
  const be = isEmpty(b);
  if (ae && be) return 0;
  if (ae) return 1;
  if (be) return -1;

  if (a instanceof Date && b instanceof Date) return a.getTime() - b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'boolean' && typeof b === 'boolean') return Number(a) - Number(b);

  const as = String(a);
  const bs = String(b);
  const an = Number(as);
  const bn = Number(bs);
  // Two numeric strings ("300.00" vs "1000.00") must not compare as text.
  if (as.trim() !== '' && bs.trim() !== '' && Number.isFinite(an) && Number.isFinite(bn)) {
    return an - bn;
  }
  return as.localeCompare(bs, 'ar');
}

/** Ascending → descending → ascending. */
export function nextDir(dir: SortDir | null | undefined): SortDir {
  return dir === 'asc' ? 'desc' : 'asc';
}

/** The arrow state a header should show. */
export function dirFor(current: SortDir | null | undefined, dir: SortDir): SortDir | null {
  return current === dir ? dir : null;
}

/**
 * A sorted copy of `rows`. Never mutates the input, so React state stays clean.
 */
export function sortRows<T>(rows: T[], opts: { get: (row: T) => SortValue; dir: SortDir }): T[] {
  const { get, dir } = opts;
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index, value: get(row) }))
    .sort((a, b) => {
      const cmp = compareValues(a.value, b.value);
      // Empty cells stay at the bottom in both directions.
      if (isEmpty(a.value) || isEmpty(b.value)) return cmp;
      if (cmp !== 0) return cmp * sign;
      return a.index - b.index;
    })
    .map((x) => x.row);
}
