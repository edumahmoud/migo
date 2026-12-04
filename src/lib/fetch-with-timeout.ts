/**
 * fetch() helpers that keep a stalled request from hanging the UI forever.
 *
 * The activation page (and anything else a phone lands on right after signup)
 * used a bare fetch(): when the request stalled inside the Android WebView the
 * page sat on its spinner with no way out. A hard timeout turns that into an
 * ordinary failure the page can show and retry.
 */

export const DEFAULT_FETCH_TIMEOUT_MS = 12_000;

/** fetch() with an AbortController timeout. Throws (AbortError) when it expires. */
export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs: number = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether a failed response is worth trying again.
 *
 * 401/403 are included on purpose: right after signup the user row and the
 * session can still be settling, so the first call answers "not yet" and the
 * same call succeeds a few seconds later. A network failure (status 0) counts
 * too. Definitive answers (400/404/409/422) do not.
 */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 401 || status === 403 || status === 408 || status === 425 || status === 429 || status >= 500;
}

/** Progressive delays between attempts, long enough to outlast a settling signup. */
export const RETRY_DELAYS_MS = [800, 2000, 4000, 8000] as const;
