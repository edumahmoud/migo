import { createHash } from 'node:crypto';

/**
 * The visitor identity we are allowed to keep.
 *
 * We never store an IP. This hash is what the counter uses to recognise the same
 * visitor twice in the same hour, and the salt rotates daily, so yesterday's
 * hashes cannot be matched against today's.
 */
export function visitorHashFromRequest(input: {
  ip: string | null;
  userAgent: string | null;
  at: Date;
  salt?: string;
}): string {
  const day = input.at.toISOString().slice(0, 10);
  const salt = input.salt ?? process.env.VISIT_HASH_SALT ?? 'attendo-visits';
  return createHash('sha256')
    .update([salt, day, input.ip ?? 'no-ip', input.userAgent ?? 'no-agent'].join('|'))
    .digest('hex');
}

/** The stored dedupe key: a hash, so the row carries no readable identifier. */
export function visitDedupeHash(source: string): string {
  return createHash('sha256').update(source).digest('hex');
}

/** The client IP as Vercel forwards it. */
export function clientIpFromHeaders(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  if (first) return first;
  return headers.get('x-real-ip')?.trim() || null;
}
