/**
 * One timer per thing being polled, however many components ask for it.
 *
 * The login page mounts two announcement components, and each of them used to run its own
 * 30-second timer against the same endpoint: two requests every 30 seconds for one screen,
 * on every open tab. This keeps a single timer per key, adds the listeners to it, and stops
 * it when the last listener goes away. It also refetches when the tab becomes visible again,
 * which is the moment a person actually sees a stale screen.
 */

type Listener = () => void;

type Entry = {
  listeners: Set<Listener>;
  timer: ReturnType<typeof setInterval> | null;
  onVisible: (() => void) | null;
};

const entries = new Map<string, Entry>();

/** Announcements change when an admin writes one; ten minutes is a refresh, not a watch. */
export const ANNOUNCEMENT_POLL_MS = 10 * 60 * 1000;

export function subscribePoll(key: string, intervalMs: number, run: Listener): () => void {
  let entry = entries.get(key);
  if (!entry) {
    entry = { listeners: new Set(), timer: null, onVisible: null };
    entries.set(key, entry);
  }
  const current = entry;
  current.listeners.add(run);

  if (!current.timer) {
    current.timer = setInterval(() => current.listeners.forEach((fn) => fn()), intervalMs);
    if (typeof document !== 'undefined') {
      current.onVisible = () => {
        if (document.visibilityState === 'visible') current.listeners.forEach((fn) => fn());
      };
      document.addEventListener('visibilitychange', current.onVisible);
    }
  }

  return () => {
    current.listeners.delete(run);
    if (current.listeners.size > 0) return;
    if (current.timer) clearInterval(current.timer);
    if (current.onVisible && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', current.onVisible);
    }
    entries.delete(key);
  };
}

/** How many timers are running, and for what. Used by the tests. */
export function activePolls(): string[] {
  return [...entries.entries()].filter(([, e]) => e.timer !== null).map(([key]) => key);
}
