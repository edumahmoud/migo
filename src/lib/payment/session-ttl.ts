/**
 * How long a gateway checkout session lives, in one place.
 *
 * The Kashier adapter sends this to the gateway as `expireAt`. Nothing else
 * reads it: a stored session is never reused (see session-guard.ts), so this is
 * only the number we ask for.
 */
export const GATEWAY_SESSION_TTL_MS = 30 * 60_000;
