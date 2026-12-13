/**
 * Keeps a browser push subscription tied to the VAPID key the site currently
 * publishes.
 *
 * Browsers bind a push subscription to the applicationServerKey it was created
 * with. If the server's VAPID pair is rotated, every old subscription still
 * looks present in the browser but every push to it is rejected, and calling
 * subscribe() again throws InvalidStateError. So before subscribing, compare
 * the existing subscription's key with the current one and drop it when they
 * differ; the caller then subscribes fresh and re-posts the new subscription.
 */
export function sameApplicationServerKey(
  existing: ArrayBuffer | null | undefined,
  current: Uint8Array,
): boolean {
  if (!existing) return false;
  const old = new Uint8Array(existing);
  if (old.length !== current.length) return false;
  for (let i = 0; i < old.length; i++) if (old[i] !== current[i]) return false;
  return true;
}

/**
 * Returns the existing subscription when it was created with the current key,
 * otherwise unsubscribes it and returns null so the caller subscribes again.
 */
export async function keepOnlyCurrentKeySubscription(
  registration: ServiceWorkerRegistration,
  currentKey: Uint8Array,
): Promise<PushSubscription | null> {
  const existing = await registration.pushManager.getSubscription();
  if (!existing) return null;
  const key = existing.options?.applicationServerKey as ArrayBuffer | null | undefined;
  if (sameApplicationServerKey(key, currentKey)) return existing;
  try {
    await existing.unsubscribe();
    console.log('[Push] Dropped a subscription made with an older VAPID key');
  } catch {
    // Already gone; subscribing again is still the right next step.
  }
  return null;
}
