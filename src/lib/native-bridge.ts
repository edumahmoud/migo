/**
 * Talking to the Android app from the site.
 *
 * The app used to inject `window.AttendoNative` / `window.AttendoBio` with
 * addJavascriptInterface, which hands the object to every frame on the page, including a
 * frame from another origin embedded in it. The app now also injects `AttendoBridge` as a
 * WebMessageListener that Android only gives to documents of our own origin, and that is
 * the channel used here.
 *
 * Every helper falls back to the old injected objects, so an app built before this change
 * keeps working exactly as it does today: an old app has no listener and simply takes the
 * old path.
 */

export type BridgeTarget = 'AttendoNative' | 'AttendoBio';

interface WebMessageListener {
  postMessage: (data: string) => void;
  addEventListener?: (type: 'message', cb: (e: { data: string }) => void) => void;
}

type Reply = { id: string; ok: boolean; result?: unknown; error?: string };

function listener(): WebMessageListener | null {
  if (typeof window === 'undefined') return null;
  const l = (window as unknown as { AttendoBridge?: WebMessageListener }).AttendoBridge;
  return l && typeof l.postMessage === 'function' ? l : null;
}

/** True when the app exposes the origin-restricted channel (app builds from this version on). */
export function hasNativeListener(): boolean {
  return listener() !== null;
}

/** The old injected objects. Still present in the app builds that predate the listener. */
export function legacyNative<T = Record<string, unknown>>(): T | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { AttendoNative?: T }).AttendoNative ?? null;
}

export function legacyBio<T = Record<string, unknown>>(): T | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { AttendoBio?: T }).AttendoBio ?? null;
}

/** True when this page can reach the app at all, through either channel. */
export function hasNativeBridge(): boolean {
  return hasNativeListener() || legacyNative() !== null;
}

const pending = new Map<string, (r: Reply) => void>();
let handlerInstalled = false;

function onReply(raw: unknown) {
  if (typeof raw !== 'string') return;
  let reply: Reply;
  try {
    reply = JSON.parse(raw) as Reply;
  } catch {
    return;
  }
  if (!reply || typeof reply.id !== 'string') return;
  const done = pending.get(reply.id);
  if (!done) return;
  pending.delete(reply.id);
  done(reply);
}

function installHandler() {
  if (handlerInstalled) return;
  const l = listener();
  if (!l) return;
  handlerInstalled = true;
  if (typeof l.addEventListener === 'function') {
    l.addEventListener('message', (e) => onReply(e.data));
  } else {
    window.addEventListener('message', (e) => onReply((e as MessageEvent).data));
  }
}

function newId(prefix: string): string {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * One call over the listener channel. Resolves undefined when the app does not answer in
 * time (or answers with an error), so the caller can fall back instead of hanging.
 */
export function callNative<T = unknown>(
  target: BridgeTarget,
  method: string,
  args: unknown[] = [],
  timeoutMs = 5000,
): Promise<T | undefined> {
  const l = listener();
  if (!l) return Promise.resolve(undefined);
  installHandler();
  const id = newId('n');
  return new Promise<T | undefined>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve(undefined);
    }, timeoutMs);
    pending.set(id, (reply) => {
      clearTimeout(timer);
      resolve(reply.ok ? (reply.result as T) : undefined);
    });
    try {
      l.postMessage(JSON.stringify({ id, target, method, args }));
    } catch {
      clearTimeout(timer);
      pending.delete(id);
      resolve(undefined);
    }
  });
}

/** A call whose answer nobody waits for (status bar tint, forced update, opening the checkout). */
export function callNativeNoWait(target: BridgeTarget, method: string, args: unknown[] = []): void {
  const l = listener();
  if (!l) return;
  try {
    l.postMessage(JSON.stringify({ id: newId('x'), target, method, args }));
  } catch {
    /* the old bridge is still there for anything that matters */
  }
}

/**
 * One value from the bridge, awaited: the listener answers asynchronously, the old object
 * answers immediately. '' when neither has an answer.
 */
export async function nativeGet(
  target: BridgeTarget,
  method: string,
  legacy?: () => string | undefined | null,
  timeoutMs = 3000,
): Promise<string> {
  if (hasNativeListener()) {
    const v = await callNative<unknown>(target, method, [], timeoutMs);
    if (typeof v === 'string') return v;
    if (typeof v === 'boolean') return v ? 'true' : 'false';
  }
  try {
    return legacy?.() ?? '';
  } catch {
    return '';
  }
}

const cache = new Map<string, string>();
let prefetched = false;

/** The values the site reads synchronously while rendering. */
const PREFETCH: Array<[BridgeTarget, string]> = [
  ['AttendoNative', 'getFcmToken'],
  ['AttendoNative', 'getDeviceId'],
  ['AttendoNative', 'getDeviceInfo'],
  ['AttendoNative', 'appVersion'],
  ['AttendoNative', 'debugInfo'],
  ['AttendoBio', 'isAvailable'],
  ['AttendoBio', 'hasLogin'],
];

/** Warms the synchronous values. Cheap, idempotent, and a no-op without the listener. */
export function prefetchNative(): void {
  if (!hasNativeListener()) return;
  if (prefetched) return;
  prefetched = true;
  for (const [target, method] of PREFETCH) {
    void callNative<unknown>(target, method).then((v) => {
      if (typeof v === 'string') cache.set(`${target}.${method}`, v);
      else if (typeof v === 'boolean') cache.set(`${target}.${method}`, v ? 'true' : 'false');
    });
  }
}

/**
 * A value the site needs synchronously: answered from the listener's cache once it has
 * replied, otherwise from the old injected object (present in every installed app).
 */
export function nativeValue(
  target: BridgeTarget,
  method: string,
  legacy?: () => string | undefined | null,
): string {
  prefetchNative();
  const cached = cache.get(`${target}.${method}`);
  if (cached !== undefined) return cached;
  try {
    return legacy?.() ?? '';
  } catch {
    return '';
  }
}

if (typeof window !== 'undefined') {
  try {
    prefetchNative();
  } catch {
    /* not in the app */
  }
}
