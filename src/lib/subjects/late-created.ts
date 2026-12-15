/**
 * A list that was read before a course was created must not hide that course.
 *
 * The subjects list is fetched in the background (silent refresh, focus, realtime fallback). A read
 * that STARTED before the insert committed returns the list as it was before the row existed, and
 * applying it replaces the row the teacher just created — the course "disappears" until something
 * fetches again. Keep any row this session already holds that the snapshot could not have seen:
 * one created at or after the moment the read started (with a small grace for clock skew).
 */
export function keepLateCreatedSubjects<T extends { id: string; created_at?: string | null }>(
  fetched: T[],
  current: T[],
  fetchStartedAt: number,
  graceMs = 5000,
): T[] {
  const seen = new Set(fetched.map((row) => row.id));
  const cutoff = fetchStartedAt - graceMs;
  const late = current.filter((row) => {
    if (seen.has(row.id)) return false;
    const createdAt = row.created_at ? Date.parse(row.created_at) : NaN;
    // A row with no readable timestamp is kept only if it is the one we just added, which the
    // caller signals by passing a cutoff; unreadable timestamps are dropped to stay predictable.
    return Number.isFinite(createdAt) && createdAt >= cutoff;
  });
  return late.length ? [...late, ...fetched] : fetched;
}
