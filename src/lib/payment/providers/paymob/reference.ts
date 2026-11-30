/**
 * Paymob rejects an Intention whose `special_reference` was already used
 * (HTTP 400), so a retry after a declined payment on the same order failed.
 * Each attempt now sends `<orderId>~<attempt>` and everything that reads the
 * reference back (webhook, adapter callback parsing) strips the suffix.
 */
const ATTEMPT_RE = /^(.+?)~[0-9a-z]{4,16}$/i;

export function buildAttemptReference(orderId: string): string {
  const attempt = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `${orderId}~${attempt}`;
}

export function stripAttemptSuffix<T extends string | undefined | null>(ref: T): T {
  if (typeof ref !== 'string') return ref;
  const m = ATTEMPT_RE.exec(ref);
  return (m ? m[1] : ref) as T;
}
