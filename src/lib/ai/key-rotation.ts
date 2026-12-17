// ============================================================
// AI Layer — key rotation runner
// ============================================================
// The Gemini provider holds several live keys and must use all of them inside
// ONE request: a 429 on the first key has to fall through to the next key
// before the request fails.
//
// This runner is the rotation itself, extracted so it can be tested without the
// SDK: the caller supplies `attempt(key)` and the callbacks that update key
// health. It never retries a key that is cooling down, and it never treats
// NOT_CONFIGURED as a rotation-worthy failure.
// ============================================================

import { AiProviderError, isAiError } from './types';
import type { ProviderId } from './types';

export interface RotatableKey {
  index: number;
  cooldownUntil: number;
  health: number;
  totalRequests?: number;
  lastUsedAt?: number;
}

export interface KeyRotationOptions<K extends RotatableKey, R> {
  /** Keys in the order they should be tried (the caller applies round-robin). */
  keys: K[];
  /** One attempt on one key. Throws on failure. */
  attempt: (key: K) => Promise<R>;
  /** Called when a key fails, before moving on. */
  onFailure: (key: K, error: AiProviderError) => void;
  /** Called when a key succeeds. */
  onSuccess: (key: K) => void;
  /** Called for each key that is actually attempted, before the attempt. */
  onAttempt?: (key: K) => void;
  /** Retry the same key once when the failure is a timeout (default true). */
  retryTimeoutOnce?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long to pause before the timeout retry (default 1000ms). */
  timeoutRetryDelayMs?: number;
  providerId?: ProviderId;
}

export interface KeyRotationResult<R> {
  result: R;
  keyIndex: number;
  attempts: number;
}

export async function runWithKeyRotation<K extends RotatableKey, R>(
  opts: KeyRotationOptions<K, R>,
): Promise<KeyRotationResult<R>> {
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retryTimeoutOnce = opts.retryTimeoutOnce ?? true;
  const retryDelay = opts.timeoutRetryDelayMs ?? 1000;

  let lastError: AiProviderError | null = null;
  let attempts = 0;

  for (const key of opts.keys) {
    const current = now();
    if (key.cooldownUntil > current) continue; // cooling down: not usable now
    if (key.health <= 0) continue;             // disabled

    for (let timeoutRetried = 0; timeoutRetried < (retryTimeoutOnce ? 2 : 1); timeoutRetried++) {
      attempts += 1;
      opts.onAttempt?.(key);
      try {
        const result = await opts.attempt(key);
        opts.onSuccess(key);
        return { result, keyIndex: key.index, attempts };
      } catch (error: unknown) {
        const classified = isAiError(error)
          ? (error as AiProviderError)
          : new AiProviderError('UNKNOWN', 'حدث خطأ غير متوقع', opts.providerId ?? 'gemini', error);

        opts.onFailure(key, classified);
        lastError = classified;

        // A provider that is not configured will never succeed on another key.
        if (classified.code === 'NOT_CONFIGURED') throw classified;

        if (classified.code === 'TIMEOUT' && timeoutRetried === 0) {
          await sleep(retryDelay);
          continue; // retry this key once
        }
        break; // move to the next key
      }
    }
  }

  throw lastError ?? new AiProviderError(
    'RATE_LIMIT',
    'جميع مفاتيح الذكاء الاصطناعي غير متاحة حالياً. يرجى المحاولة بعد دقيقة',
    opts.providerId ?? 'gemini',
  );
}
