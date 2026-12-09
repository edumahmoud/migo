/**
 * Test helper: several suites replace `@/lib/supabase-server` with a partial mock.
 * Bun keeps a module mock for the rest of the process, so a suite that imports
 * `getSupabaseServerClient` after such a mock failed at import time with
 * "Export named 'getSupabaseServerClient' not found". Wrapping the mock keeps
 * the named export present and pointing at the same fake client.
 */
export function withGetSupabaseServerClient<T extends Record<string, unknown>>(
  mock: T,
): T & { getSupabaseServerClient: () => unknown } {
  return {
    ...mock,
    getSupabaseServerClient:
      (mock.getSupabaseServerClient as (() => unknown) | undefined) ?? (() => mock.supabaseServer),
  };
}
